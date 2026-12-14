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
  baseRev: number;
  /** The body at `baseRev`; the empty document when the editor had none. Never `null`. */
  baseContent: unknown;
  /** What the member typed. */
  content: unknown;
  /**
   * The live session's document the typed text could not be merged into. A draft saved from this
   * edit has no stored revision with this text yet (the session materializes later), so a host
   * that needs to show the overlap right away reads it from here.
   */
  theirsContent: unknown;
};

export type DocCollabSessionOptions = {
  api: DocCollabApi;
  port: CollabEditorPort;
  /** The unsaved local text could not be merged into the session: keep it as an offline draft. */
  onDiverged(edit: DivergedLocalEdit): void;
  /** The session cannot continue (closed on the server and re-entering failed, access lost). */
  onFailure(error: unknown): void;
  /** A state change the host shows: `synced` is false while steps wait to be sent. */
  onChange?(): void;
};

export type DocCollabSession = {
  /** Sends what is pending. `blocked` when it could not (offline, a rejected submit). */
  flush(): Promise<"clean" | "saved" | "blocked">;
  /** Unsent steps exist. */
  hasUnsynced(): boolean;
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

const isOtInactive = (error: unknown) =>
  (error as { data?: { reason?: string } } | null)?.data?.reason === "OT_INACTIVE";

/**
 * Attaches one editor to a doc's OT session (the solo -> OT handover, AC14, race 1):
 *
 * 1. `enterOt` freezes solo saves (`saveBody` answers `OT_ACTIVE`) and returns the epoch.
 * 2. The editor adopts the session's snapshot. Text typed alone since the body was loaded is
 *    three-way merged `(loaded body, typed text, snapshot)`, applied on top as ordinary steps, so
 *    nothing is lost; a text the merge cannot place goes to `onDiverged` (an offline draft) first.
 * 3. The collab plugin starts at the snapshot's version and the controller batches the sending.
 *
 * An `OT_INACTIVE` answer (the session closed) re-enters once with a fresh epoch.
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

  /** The last document the server is known to hold: the base of a re-entry's three-way merge. */
  let confirmed: { content: unknown; rev: number } | null = null;
  let failed = false;

  const readHead = readOtHead.bind(null, api);

  const start = async (): Promise<void> => {
    const { otEpoch } = await api.enterOt();
    const schema = port.getState().schema;
    const head = await readHead(otEpoch, schema);
    if (disposed) return;
    const state = port.getState();
    const headJson: unknown = head.doc.toJSON();

    // What to leave in the editor on top of the session's document. The base of the merge is the
    // body the editor loaded; on a re-entry it is what the dead epoch last confirmed, because the
    // loaded body is from before the editors started.
    let final: Node = head.doc;
    const base = confirmed ?? port.getLoaded();
    const dirty =
      confirmed === null ? port.isDirty() : !state.doc.eq(Node.fromJSON(schema, confirmed.content));
    if (dirty) {
      const mine: unknown = state.doc.toJSON();
      const merged = base === null ? null : mergeDocuments(base.content, mine, headJson);
      if (base !== null && merged !== null && merged.status === "clean") {
        final = Node.fromJSON(schema, merged.content);
      } else {
        options.onDiverged({
          baseRev: base?.rev ?? 0,
          baseContent: base?.content ?? EMPTY_DOC,
          content: mine,
          theirsContent: headJson,
        });
      }
    }
    confirmed = { content: headJson, rev: base?.rev ?? 0 };

    // 1) Adopt the session's document before the collab plugin exists: it is the shared start.
    dispatchTransform(head.doc, false);
    plugin = collab({ version: head.version });
    port.registerPlugin(plugin);
    const host = {
      getState: () => port.getState(),
      dispatch: (tr: Transaction) => port.dispatch(tr),
    };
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
      onError: (error) => {
        if (isOtInactive(error)) void reenter();
        else options.onFailure(error);
      },
    });
    const active = controller;
    cleanups.push(
      port.onUpdate(() => {
        // Nothing unsent means the editor equals the server's document: remember it.
        if (sendableSteps(port.getState()) === null) {
          confirmed = { content: port.getState().doc.toJSON(), rev: confirmed?.rev ?? 0 };
        }
        active.localChange();
        options.onChange?.();
      }),
      api.watchLatestVersion(otEpoch, (version) => active.remoteVersion(version)),
    );
    // 2) The merged local text goes in as ordinary steps and is sent with the next batch.
    dispatchTransform(final, true);
    options.onChange?.();
  };

  const teardown = () => {
    for (const stop of cleanups.splice(0)) stop();
    controller?.dispose();
    controller = undefined;
    if (plugin !== undefined) {
      port.unregisterPlugin(plugin.spec.key ?? "collab");
      plugin = undefined;
    }
  };

  const reenter = async () => {
    if (reentering || disposed) return;
    reentering = true;
    try {
      // Unsent steps of the dead epoch stay in the document: the next attach sees them as typed
      // text and merges them over the new snapshot.
      teardown();
      await start();
    } catch (error) {
      // Without a controller nothing sends the typed text: the session reports unsynced work.
      failed = true;
      options.onFailure(error);
    } finally {
      reentering = false;
    }
  };

  await start();

  return {
    async flush() {
      if (controller === undefined) return "blocked";
      const pending = sendableSteps(port.getState()) !== null;
      if (!pending) return "clean";
      try {
        await controller.flushNow();
      } catch {
        return "blocked";
      }
      return sendableSteps(port.getState()) === null ? "saved" : "blocked";
    },
    hasUnsynced: () =>
      failed || (controller !== undefined && sendableSteps(port.getState()) !== null),
    detach() {
      disposed = true;
      teardown();
      // What the server holds is the baseline of whatever happens next (solo or offline editing).
      if (confirmed !== null) port.rebase?.(confirmed.content);
      options.onChange?.();
    },
  };
}
