import { mergeDocuments } from "@rumik/domain/docs";
import { docDiffTransform } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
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
};

/** Read throttle of other editors' steps: peers see an edit within about this long. */
export const DOCS_OT_REMOTE_PULL_MS = 2_000;
/** A snapshot is a compaction, not a sync point: rare is fine. */
export const DOCS_OT_SNAPSHOT_MS = 5_000;

export type DivergedLocalEdit = { baseRev: number; baseContent: unknown; content: unknown };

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

  const start = async (): Promise<void> => {
    const { otEpoch } = await api.enterOt();
    const snapshot = await api.getSnapshot(otEpoch);
    if (disposed) return;
    if (snapshot.content === null || snapshot.version === undefined) {
      throw new Error("The collaboration session has no document yet.");
    }
    const state = port.getState();
    const schema = state.schema;
    const snapshotJson: unknown = JSON.parse(snapshot.content);
    const snapshotDoc = Node.fromJSON(schema, snapshotJson);

    // What to leave in the editor on top of the snapshot.
    let final: Node = snapshotDoc;
    if (port.isDirty()) {
      const loaded = port.getLoaded();
      const mine: unknown = state.doc.toJSON();
      const merged = loaded === null ? null : mergeDocuments(loaded.content, mine, snapshotJson);
      if (loaded !== null && merged !== null && merged.status === "clean") {
        final = Node.fromJSON(schema, merged.content);
      } else {
        options.onDiverged({
          baseRev: loaded?.rev ?? 0,
          baseContent: loaded?.content ?? null,
          content: mine,
        });
      }
    }

    // 1) Adopt the snapshot before the collab plugin exists: it is the shared starting point.
    dispatchTransform(snapshotDoc, false);
    plugin = collab({ version: snapshot.version });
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
    hasUnsynced: () => controller !== undefined && sendableSteps(port.getState()) !== null,
    detach() {
      disposed = true;
      teardown();
      options.onChange?.();
    },
  };
}
