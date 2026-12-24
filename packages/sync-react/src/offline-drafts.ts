// Offline doc drafts as hooks (Layer 7.3). A draft is the body a member typed while offline and
// the body they started from; the engine never writes one, the editor does, and the reconnect
// merge (`@rumik/application/docs`) reads it. The reader has no engine event for a draft write,
// so the actions tell it which table changed.
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ILocalStore, OfflineDocDraft } from "@rumik/domain/repositories";
import { useReaderKey, useSyncEngine } from "./hooks";
import { serializeOnStore } from "./replica-draft";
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

const draftQueues = new WeakMap<object, object>();

/**
 * One queue per store for reads and writes of offline drafts. It is not the store's own queue
 * (`serializeOnStore`), which a publish holds while it waits for the network: text typed meanwhile
 * must reach the disk at once. A task may only touch the local store, never the network.
 */
export function serializeOfflineDrafts<T>(store: object, task: () => Promise<T>): Promise<T> {
  let queue = draftQueues.get(store);
  if (queue === undefined) {
    queue = {};
    draftQueues.set(store, queue);
  }
  return serializeOnStore(queue, task);
}

export type OfflineDraftActions = {
  /**
   * Stores the text typed offline. The first save of a doc fixes the body it started from
   * (`baseBodyRev`, `baseContent`); later saves only replace `draftContent`.
   */
  save(
    input: Omit<OfflineDocDraft, "updatedAt">,
    options?: { shouldWrite?: () => boolean },
  ): Promise<boolean>;
  /** Removes a draft: after a publish, or when the member discards it. */
  discard(docId: string): Promise<void>;
  /** Tells the readers a draft was removed by someone else (the merge deleted it already). */
  refresh(): void;
};

export function useOfflineDraftActions(now: () => number = Date.now): OfflineDraftActions {
  const { store, reader } = useSyncEngine();
  const save = useCallback(
    (input: Omit<OfflineDocDraft, "updatedAt">, options?: { shouldWrite?: () => boolean }) =>
      serializeOfflineDrafts(store, async () => {
        if (options?.shouldWrite !== undefined && !options.shouldWrite()) return false;
        const existing = await store.getOfflineDraft(input.docId);
        const ts = now();
        const updatedAt =
          existing !== null && ts <= existing.updatedAt ? existing.updatedAt + 1 : ts;
        await store.putOfflineDraft({ ...input, updatedAt });
        reader.touch([OFFLINE_DRAFTS_TABLE]);
        return true;
      }),
    [store, reader, now],
  );
  const discard = useCallback(
    (docId: string) =>
      serializeOfflineDrafts(store, async () => {
        await store.deleteOfflineDraft(docId);
        reader.touch([OFFLINE_DRAFTS_TABLE]);
      }),
    [store, reader],
  );
  const refresh = useCallback(() => reader.touch([OFFLINE_DRAFTS_TABLE]), [reader]);
  return useMemo(() => ({ save, discard, refresh }), [save, discard, refresh]);
}

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

/**
 * The bodies this editor has seen, by revision. The editor loads a body once and keeps it while
 * newer revisions arrive, so the merge base of a first offline edit is the body of the revision the
 * editor holds (`baseRev` of its save), never whatever the server query shows at that moment.
 */
export function useLoadedBodies(current: { rev: number; content: unknown } | null | undefined) {
  const seen = useRef(new Map<number, unknown>());
  useEffect(() => {
    if (current === undefined) return;
    if (current === null) seen.current.set(0, EMPTY_DOC);
    else seen.current.set(current.rev, current.content);
  }, [current]);
  return useMemo(
    () => ({
      /** A body this editor saved or reloaded, which the server query may not show yet. */
      remember: (rev: number, content: unknown) => void seen.current.set(rev, content),
      contentOf: (rev: number): unknown => seen.current.get(rev),
    }),
    [],
  );
}

/**
 * How many doc drafts a sign-out would delete, read when the member asks. Drafts that cannot be
 * read count as one, so the member is still asked.
 */
export async function countOfflineDrafts(store: ILocalStore): Promise<number> {
  try {
    return (await store.listOfflineDrafts()).length;
  } catch {
    return 1;
  }
}

/** What a sign-out that empties the replica deletes for good, as a sentence. */
export function unsyncedLossText(pending: number, drafts: number): string {
  const changes = `${pending} ${pending === 1 ? "change has" : "changes have"} not synced`;
  if (drafts === 0) return `${changes} and will be lost.`;
  const local = `${drafts} ${drafts === 1 ? "doc draft is" : "doc drafts are"} only on this device`;
  return pending === 0
    ? `${local} and will be lost.`
    : `${changes} and ${local}. They will be lost.`;
}
