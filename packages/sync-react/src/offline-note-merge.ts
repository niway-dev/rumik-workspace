// Offline note drafts and their reconnect merge as hooks (Quick Notes, Layer 1). The twin of
// `offline-drafts.ts` and `offline-doc-merge.ts`: a note draft is the body typed offline plus the
// body it started from, the merge session is the doc one (a note conflict opens in the same
// resolution view), and the draft is deleted only once it was published or discarded.
import { cacheNoteBody } from "./note-body-cache";
import { useCallback, useMemo } from "react";
import {
  publishResolvedNoteMerge,
  reconcileOfflineNoteDraft,
  type OfflineNoteMergeDeps,
} from "@rumik/application/docs";
import type { OfflineNoteDraft } from "@rumik/domain/repositories";
import { useReaderKey, useSyncEngine, useSyncPendingCount } from "./hooks";
import {
  useOfflineMergeSession,
  type MergeBackend,
  type OfflineDocMerge,
  type OfflineMergeSessionOptions,
} from "./offline-doc-merge";
import { OFFLINE_NOTE_DRAFTS_TABLE, noteDraftsKey, noteOrphansKey } from "./replica-reader";

/** The draft of `noteId`: `undefined` until read, `null` when the note has none. */
export function useOfflineNoteDraft(noteId: string): OfflineNoteDraft | null | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(noteDraftsKey(noteId), () => store.getOfflineNoteDraft(noteId));
}

/** Every note draft on this device, oldest first. */
export function useOfflineNoteDrafts(): OfflineNoteDraft[] | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(noteDraftsKey(), () => store.listOfflineNoteDrafts());
}

/** Note drafts whose scope or note is gone: their text exists nowhere else, so the UI warns about them. */
export function useOrphanedNoteDrafts(): OfflineNoteDraft[] | undefined {
  const { engine } = useSyncEngine();
  return useReaderKey(noteOrphansKey(), () => engine.listOrphanedNoteDrafts());
}

export type OfflineNoteDraftActions = {
  /** Stores the text typed offline; the first save of a note fixes the body it started from. */
  save(input: Omit<OfflineNoteDraft, "updatedAt">): Promise<void>;
  /** Removes a draft: after a publish, or when the member discards it. */
  discard(noteId: string): Promise<void>;
  /** Tells the readers a draft was removed by someone else (the merge deleted it already). */
  refresh(): void;
};

export function useOfflineNoteDraftActions(now: () => number = Date.now): OfflineNoteDraftActions {
  const { store, reader } = useSyncEngine();
  const save = useCallback(
    async (input: Omit<OfflineNoteDraft, "updatedAt">) => {
      await store.putOfflineNoteDraft({ ...input, updatedAt: now() });
      reader.touch([OFFLINE_NOTE_DRAFTS_TABLE]);
    },
    [store, reader, now],
  );
  const discard = useCallback(
    async (noteId: string) => {
      await store.deleteOfflineNoteDraft(noteId);
      reader.touch([OFFLINE_NOTE_DRAFTS_TABLE]);
    },
    [store, reader],
  );
  const refresh = useCallback(() => reader.touch([OFFLINE_NOTE_DRAFTS_TABLE]), [reader]);
  return useMemo(() => ({ save, discard, refresh }), [save, discard, refresh]);
}

export type OfflineNoteMergeOptions = Omit<
  OfflineMergeSessionOptions,
  "docId" | "deps" | "proposal" | "onDiscardProposal"
> & {
  noteId: string;
  /** The server calls (`notes:getNoteBody`, `notes:saveNoteBody`); `store` comes from the sync context. */
  deps: Omit<OfflineNoteMergeDeps, "store">;
};

/**
 * The reconnect merge of one note. It reconciles the draft when the device is online and the
 * note's queued create (if any) committed, holds the conflict and the member's choices, and
 * publishes only on an explicit `publish()`. The shape is {@link OfflineDocMerge}.
 */
export function useOfflineNoteMerge(options: OfflineNoteMergeOptions): OfflineDocMerge {
  const { noteId, deps, ...rest } = options;
  const { store, reader } = useSyncEngine();
  const draft = useOfflineNoteDraft(noteId);
  const actions = useOfflineNoteDraftActions();
  // A queued create leaves the outbox when it commits, which is the cue to try the draft again.
  const pending = useSyncPendingCount();
  // A body the merge published is the confirmed one: keep it for the offline reopen.
  const mergeDeps = (): OfflineNoteMergeDeps => ({
    store,
    ...deps,
    saveBody: async (input) => {
      const saved = await deps.saveBody(input);
      await cacheNoteBody(store, reader, {
        noteId: input.noteId,
        rev: saved.rev,
        content: input.content,
      }).catch(() => undefined);
      return saved;
    },
  });
  const backend: MergeBackend = {
    hasDraft: draft !== null && draft !== undefined,
    draftLoaded: draft !== undefined,
    reconcile: () => reconcileOfflineNoteDraft(mergeDeps(), noteId),
    publish: (conflict, resolutions) =>
      publishResolvedNoteMerge(mergeDeps(), conflict, resolutions),
    discard: (id) => actions.discard(id),
    refresh: () => actions.refresh(),
    retryKey: pending,
  };
  return useOfflineMergeSession({ ...rest, docId: noteId }, backend);
}
