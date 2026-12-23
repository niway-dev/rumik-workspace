import { mergeDocuments } from "@rumik/domain/docs";
import { docDiffTransform } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import type { EditorState, Plugin, PluginKey, Transaction } from "@tiptap/pm/state";
import { collab, sendableSteps } from "prosemirror-collab";
import type { DocCollabApi } from "./doc-collab-api";
import { createOtSyncController, type OtSyncController } from "./ot-sync-controller";
import { DOCS_OT_BATCH } from "./step-batcher";

/**
 * What the OT session needs of the editor. The editor view (`@rumik/web-ui`) implements it over its
 * Tiptap editor; this package declares only the shape, so it needs neither Tiptap nor web-ui.
 */
export type CollabEditorPort = {
  getState(): EditorState;
  dispatch(tr: Transaction): void;
  registerPlugin(plugin: Plugin): void;
  unregisterPlugin(key: PluginKey | string): void;
  /** Subscribes to document changes (local or remote). Returns the unsubscribe. */
  onUpdate(listener: () => void): () => void;
  /** The body the editor loaded and its revision; `null` before the first load. */
  getLoaded(): { rev: number; content: unknown } | null;
  /** Typed text differs from the loaded body (solo mode). */
  isDirty(): boolean;
  /** Tells the view the sync state changed, so it can refresh what it shows (the dirty dot). */
  notifyChanged(): void;
  /**
   * The session detached and `content` is the last document the server confirmed. The view makes it
   * its baseline (with the newest stored revision it knows), so text typed after the detach, and
   * steps that never reached the server, count as unsaved and an offline edit starts from a base
   * that includes what the others wrote meanwhile.
   */
  rebase?(content: unknown): void;
};

/** Read throttle of other editors' steps: peers see an edit within about this long. */
export const DOCS_OT_REMOTE_PULL_MS = 2_000;
/** A snapshot is a compaction, not a sync point: rare is fine. */
export const DOCS_OT_SNAPSHOT_MS = 5_000;

/** The empty document: the merge base of a body that was never saved. */
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export type DivergedLocalEdit = {
  /**
   * `merge-conflict`: the typed text overlaps what the others wrote. `rejected`: the session cannot
   * take the typed text (a step over the size cap, or a refused submit); nobody else need have
   * touched it, so a host must not call it a conflict with a collaborator.
   */
  reason: "merge-conflict" | "rejected";
  baseRev: number;
  /** The body at `baseRev`; the empty document when the editor had none. Never `null`. */
  baseContent: unknown;
  /** What the member typed. */
  content: unknown;
  /**
   * The live session's document the typed text could not be merged into (or sent to). A draft
   * saved from this edit has no stored revision with this text yet (the session materializes
   * later), so a host that needs to show the overlap right away reads it from here.
   */
  theirsContent: unknown;
};

export type DocCollabSessionOptions = {
  api: DocCollabApi;
  port: CollabEditorPort;
  /** The unsaved local text could not reach the session: keep it as an offline draft. */
  onDiverged(edit: DivergedLocalEdit): void;
  /**
   * The session cannot continue (closed on the server and re-entering failed, access lost), or the
   * watch of the session keeps failing.
   */
  onFailure(error: unknown): void;
  /** A state change the host shows: `synced` is false while steps wait to be sent. */
  onChange?(): void;
};

export type DocCollabSession = {
  /**
   * Sends what is pending. `blocked` when it could not (offline, a rejected submit, a session being
   * re-entered or torn down). Never rejects.
   */
  flush(): Promise<"clean" | "saved" | "blocked">;
  /** Unsent steps exist, or typed text may exist that nothing is sending. */
  hasUnsynced(): boolean;
  /**
   * The `otSession.epoch` the live server doc shows. A newer one than the session entered means
   * someone else opened a new session: re-enter it. This session's own epoch, an older (stale) one
   * and `undefined` are ignored.
   */
  observeEpoch(epoch: number | undefined): void;
  /** Stops syncing and removes the collab plugin. Does not flush: call `flush()` first. */
  detach(): void;
};

/**
 * The document of a live session: its snapshot plus every step after it (a snapshot is a
 * compaction, the log may be ahead).
 */
export async function readOtHead(
  api: Pick<DocCollabApi, "getSnapshot" | "getSteps">,
  otEpoch: number,
  schema: EditorState["schema"],
): Promise<{ doc: Node; version: number }> {
  const snapshot = await api.getSnapshot(otEpoch);
  if (snapshot.content === null || snapshot.version === undefined) {
    throw new Error("The collaboration session has no document yet.");
  }
  let version = snapshot.version;
  const transform = new Transform(Node.fromJSON(schema, JSON.parse(snapshot.content)));
  for (;;) {
    const page = await api.getSteps(otEpoch, version);
    if (page.steps.length === 0) break;
    for (const raw of page.steps) transform.step(Step.fromJSON(schema, JSON.parse(raw)));
    version = page.version;
  }
  return { doc: transform.doc, version };
}

const errorData = (error: unknown) =>
  (error as { data?: { code?: string; reason?: string } } | null)?.data;

const isOtInactive = (error: unknown) => errorData(error)?.reason === "OT_INACTIVE";

/** Codes of a caller who may no longer read the doc: retrying cannot help. */
const ACCESS_LOST_CODES = new Set([
  "UNAUTHENTICATED",
  "MEMBER_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "ACCESS_LOST",
]);

/** How long a failed watch of the session waits before subscribing again. */
export const DOCS_OT_WATCH_RETRY_MS = 1_000;
/** Recoveries in a row (no version read in between) before the session gives up and says so. */
const MAX_RECOVERIES = 3;

/**
 * Attaches one editor to a doc's OT session (the solo -> OT handover, AC14, race 1):
 *
 * 1. `enterOt` freezes solo saves (`saveBody` answers `OT_ACTIVE`) and returns the epoch.
 * 2. The editor adopts the session's snapshot. Text typed alone since the body was loaded is
 *    three-way merged `(loaded body, typed text, snapshot)`, applied on top as ordinary steps, so
 *    nothing is lost; a text the merge cannot place goes to `onDiverged` (an offline draft) first.
 * 3. The collab plugin starts at the snapshot's version and the controller batches the sending.
 *
 * An `OT_INACTIVE` answer (the session closed) or a newer epoch (`observeEpoch`) re-enters with a
 * fresh epoch. Every re-entry goes through one serialized path.
 */
export async function attachDocCollab(options: DocCollabSessionOptions): Promise<DocCollabSession> {
  const { api, port } = options;
  let disposed = false;
  let controller: OtSyncController | undefined;
  let plugin: Plugin | undefined;
  const cleanups: Array<() => void> = [];
  let reentering = false;

  const dispatchTransform = (target: Node, addToHistory: boolean) => {
    const state = port.getState();
    const transform = docDiffTransform(state.doc, target);
    if (transform === null) return;
    const tr = state.tr;
    for (const step of transform.steps) tr.step(step);
    // Adopting the snapshot is not something the member did: undo must not revert it.
    if (!addToHistory) tr.setMeta("addToHistory", false);
    port.dispatch(tr);
  };

  /**
   * The last document the server is known to hold (the base of a re-entry's three-way merge and the
   * baseline after a detach), and the stored revision the editor started from. The controller moves
   * it on with every step the server accepts.
   */
  let confirmed: { doc: Node; rev: number } | null = null;
  let failed = false;
  /** The session refused the typed text for good: nothing is sent or re-entered any more. */
  let terminal = false;
  /** The document last handed to `onDiverged` as refused. */
  let refused: Node | undefined;
  /** Unsent text existed when the session detached. */
  let leftUnsent = false;
  /** The epoch this session entered, and the newest one the server doc showed. */
  let ownEpoch = 0;
  let seenEpoch = 0;
  /** Bumped by every teardown: callbacks of an earlier epoch are ignored. */
  let generation = 0;
  let recoveries = 0;
  let rewatchTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;

  const readHead = readOtHead.bind(null, api);

  const reportRefused = () => {
    if (confirmed === null) return;
    const doc = port.getState().doc;
    if (refused?.eq(doc)) return;
    refused = doc;
    const content: unknown = confirmed.doc.toJSON();
    // The view makes the confirmed text its baseline and says which stored revision that is.
    port.rebase?.(content);
    options.onDiverged({
      reason: "rejected",
      baseRev: port.getLoaded()?.rev ?? confirmed.rev,
      baseContent: content,
      content: doc.toJSON(),
      theirsContent: content,
    });
  };

  /**
   * The subscription to the session's version. A closed session re-enters; lost access ends the
   * session; any other error subscribes again, and is reported when it keeps failing.
   */
  const watchVersion = (otEpoch: number, active: OtSyncController) => {
    const current = generation;
    stopWatching = api.watchLatestVersion(
      otEpoch,
      (version) => {
        if (current !== generation) return;
        if (version !== null) recoveries = 0;
        active.remoteVersion(version);
      },
      // Deferred: a watch may answer inside the subscribing call, before the attach is done.
      (error) =>
        queueMicrotask(() => {
          if (current !== generation || disposed || failed || terminal) return;
          if (ACCESS_LOST_CODES.has(errorData(error)?.code ?? "")) {
            failed = true;
            options.onFailure(error);
            return;
          }
          if (isOtInactive(error)) {
            void reenter(error);
            return;
          }
          recoveries += 1;
          if (recoveries === MAX_RECOVERIES) options.onFailure(error);
          if (recoveries >= MAX_RECOVERIES || rewatchTimer !== undefined) return;
          rewatchTimer = setTimeout(() => {
            rewatchTimer = undefined;
            stopWatching?.();
            watchVersion(otEpoch, active);
          }, DOCS_OT_WATCH_RETRY_MS);
        }),
    );
  };

  const start = async (): Promise<void> => {
    const { otEpoch } = await api.enterOt();
    if (disposed) return;
    ownEpoch = otEpoch;
    const schema = port.getState().schema;
    const head = await readHead(otEpoch, schema);
    if (disposed) return;
    const state = port.getState();
    const headJson: unknown = head.doc.toJSON();

    // What to leave in the editor on top of the session's document. The base of the merge is the
    // body the editor loaded; on a re-entry it is what the dead epoch last confirmed, because the
    // loaded body is from before the editors started.
    let final: Node = head.doc;
    const base =
      confirmed === null
        ? port.getLoaded()
        : { content: confirmed.doc.toJSON() as unknown, rev: confirmed.rev };
    const dirty = confirmed === null ? port.isDirty() : !state.doc.eq(confirmed.doc);
    if (dirty) {
      const mine: unknown = state.doc.toJSON();
      const merged = base === null ? null : mergeDocuments(base.content, mine, headJson);
      if (base !== null && merged !== null && merged.status === "clean") {
        final = Node.fromJSON(schema, merged.content);
      } else {
        options.onDiverged({
          reason: "merge-conflict",
          baseRev: base?.rev ?? 0,
          baseContent: base?.content ?? EMPTY_DOC,
          content: mine,
          theirsContent: headJson,
        });
      }
    }
    confirmed = { doc: head.doc, rev: base?.rev ?? 0 };

    // 1) Adopt the session's document before the collab plugin exists: it is the shared start.
    dispatchTransform(head.doc, false);
    plugin = collab({ version: head.version });
    port.registerPlugin(plugin);
    const host = {
      getState: () => port.getState(),
      dispatch: (tr: Transaction) => port.dispatch(tr),
    };
    const current = generation;
    controller = createOtSyncController({
      schema,
      host,
      transport: {
        submitSteps: (args) => api.submitSteps(otEpoch, args),
        getSteps: (version) => api.getSteps(otEpoch, version),
        submitSnapshot: (args) => api.submitSnapshot(otEpoch, args),
      },
      batch: DOCS_OT_BATCH,
      remotePullMs: DOCS_OT_REMOTE_PULL_MS,
      snapshotDebounceMs: DOCS_OT_SNAPSHOT_MS,
      confirmedDoc: head.doc,
      onConfirmed: (doc) => {
        confirmed = { doc, rev: confirmed?.rev ?? 0 };
      },
      onTerminal: () => {
        if (current !== generation) return;
        terminal = true;
        reportRefused();
        options.onChange?.();
      },
      onError: (error) => {
        if (current !== generation) return;
        if (isOtInactive(error)) void reenter(error);
        else options.onFailure(error);
      },
    });
    const active = controller;
    cleanups.push(
      port.onUpdate(() => {
        active.localChange();
        options.onChange?.();
      }),
    );
    watchVersion(otEpoch, active);
    // 2) The merged local text goes in as ordinary steps and is sent with the next batch.
    dispatchTransform(final, true);
    options.onChange?.();
  };

  const teardown = () => {
    generation += 1;
    if (rewatchTimer !== undefined) clearTimeout(rewatchTimer);
    rewatchTimer = undefined;
    stopWatching?.();
    stopWatching = undefined;
    for (const stop of cleanups.splice(0)) stop();
    controller?.dispose();
    controller = undefined;
    if (plugin !== undefined) {
      port.unregisterPlugin(plugin.spec.key ?? "collab");
      plugin = undefined;
    }
  };

  /**
   * The one recovery path. A call while it runs is absorbed: it enters the server's newest session
   * anyway, and a newer epoch seen meanwhile makes it go round again. `cause` is the error that
   * asked for it; a session that keeps closing under us gives up.
   */
  const reenter = async (cause?: unknown) => {
    if (reentering || disposed || terminal) return;
    if (cause !== undefined) {
      recoveries += 1;
      if (recoveries > MAX_RECOVERIES) {
        failed = true;
        options.onFailure(cause);
        return;
      }
    }
    reentering = true;
    failed = false;
    try {
      // Unsent steps of the dead epoch stay in the document: the next attach sees them as typed
      // text and merges them over the new snapshot.
      for (;;) {
        teardown();
        options.onChange?.();
        try {
          await start();
        } catch (error) {
          // An entry overtaken by a newer session fails with it: go round, but not for ever.
          recoveries += 1;
          if (disposed || seenEpoch <= ownEpoch || recoveries > MAX_RECOVERIES) throw error;
          continue;
        }
        if (disposed || seenEpoch <= ownEpoch) break;
      }
    } catch (error) {
      // Without a controller nothing sends the typed text: the session reports unsynced work.
      teardown();
      failed = true;
      if (!disposed) options.onFailure(error);
    } finally {
      reentering = false;
    }
    if (!disposed) options.onChange?.();
  };

  /** The collab plugin and its controller are mounted and not being replaced. */
  const attached = () =>
    !reentering &&
    controller !== undefined &&
    plugin !== undefined &&
    plugin.getState(port.getState()) !== undefined;

  await start();

  return {
    async flush() {
      const current = controller;
      if (current === undefined || !attached()) return "blocked";
      const pending = sendableSteps(port.getState()) !== null;
      if (!pending) return "clean";
      try {
        await current.flushNow();
      } catch {
        return "blocked";
      }
      // The session may have closed and been torn down or replaced while the steps were sent.
      if (controller !== current || !attached()) return "blocked";
      return sendableSteps(port.getState()) === null ? "saved" : "blocked";
    },
    hasUnsynced() {
      if (disposed) return leftUnsent;
      return failed || !attached() || sendableSteps(port.getState()) !== null;
    },
    observeEpoch(epoch) {
      if (disposed || epoch === undefined || epoch <= seenEpoch) return;
      seenEpoch = epoch;
      // Our own `enterOt` showing up on the server doc, or an answer older than it.
      if (epoch <= ownEpoch) return;
      recoveries = 0;
      void reenter();
    },
    detach() {
      if (disposed) return;
      disposed = true;
      try {
        leftUnsent = failed || !attached() || sendableSteps(port.getState()) !== null;
        // Text typed since the refusal reaches the draft too.
        if (terminal) reportRefused();
      } finally {
        teardown();
      }
      // What the server holds is the baseline of whatever happens next (solo or offline editing).
      if (confirmed !== null) port.rebase?.(confirmed.doc.toJSON());
      options.onChange?.();
    },
  };
}
