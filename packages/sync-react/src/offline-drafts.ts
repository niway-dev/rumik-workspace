// Offline doc drafts as hooks (Layer 7.3). A draft is the body a member typed while offline and
// the body they started from; the engine never writes one, the editor does, and the reconnect
// merge (`@rumik/application/docs`) reads it. The reader has no engine event for a draft write,
// so the actions tell it which table changed.
import { useCallback, useMemo } from "react";
import type { OfflineDocDraft } from "@rumik/domain/repositories";
import { useReaderKey, useSyncEngine } from "./hooks";
import { draftsKey, orphansKey } from "./replica-reader";

const OFFLINE_DRAFTS_TABLE = "$offlineDrafts";

/** The draft of `docId`: `undefined` until read, `null` when the doc has none. */
export function useOfflineDraft(docId: string): OfflineDocDraft | null | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(draftsKey(docId), () => store.getOfflineDraft(docId));
}

/** Every draft on this device, oldest first. */
export function useOfflineDrafts(): OfflineDocDraft[] | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(draftsKey(), () => store.listOfflineDrafts());
}

/** Drafts of scopes the member lost: their text exists nowhere else, so the UI warns about them. */
export function useOrphanedDrafts(): OfflineDocDraft[] | undefined {
  const { engine } = useSyncEngine();
  return useReaderKey(orphansKey(), () => engine.listOrphanedDrafts());
}

export type OfflineDraftActions = {
  /**
   * Stores the text typed offline. The first save of a doc fixes the body it started from
   * (`baseBodyRev`, `baseContent`); later saves only replace `draftContent`.
   */
  save(input: Omit<OfflineDocDraft, "updatedAt">): Promise<void>;
  /** Removes a draft: after a publish, or when the member discards it. */
  discard(docId: string): Promise<void>;
};

export function useOfflineDraftActions(now: () => number = Date.now): OfflineDraftActions {
  const { store, reader } = useSyncEngine();
  const save = useCallback(
    async (input: Omit<OfflineDocDraft, "updatedAt">) => {
      await store.putOfflineDraft({ ...input, updatedAt: now() });
      reader.touch([OFFLINE_DRAFTS_TABLE]);
    },
    [store, reader, now],
  );
  const discard = useCallback(
    async (docId: string) => {
      await store.deleteOfflineDraft(docId);
      reader.touch([OFFLINE_DRAFTS_TABLE]);
    },
    [store, reader],
  );
  return useMemo(() => ({ save, discard }), [save, discard]);
}
