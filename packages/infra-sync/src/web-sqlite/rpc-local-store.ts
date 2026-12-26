import type {
  AccessState,
  ILocalStore,
  LocalBatch,
  LocalRow,
  OfflineDocDraft,
  OfflineNoteDraft,
  OptimisticRows,
  OutboxItem,
  RejectedItem,
  RowKey,
  RowToken,
} from "@rumik/domain/repositories";
import type { RpcMethod } from "./protocol";

/**
 * `ILocalStore` as one `call(method, args)` function. The leader's worker bridge and the
 * follower's RPC client differ only in how a call travels.
 */
export abstract class RpcLocalStore implements ILocalStore {
  protected abstract call<T>(method: RpcMethod, args: unknown[]): Promise<T>;
  abstract clear(): Promise<void>;

  getAccessState(): Promise<AccessState | null> {
    return this.call("getAccessState", []);
  }
  setAccessState(state: AccessState): Promise<void> {
    return this.call("setAccessState", [state]);
  }
  getCursors(): Promise<Record<string, number>> {
    return this.call("getCursors", []);
  }
  applyBatch(batch: LocalBatch): Promise<void> {
    return this.call("applyBatch", [batch]);
  }
  applyBatchChecked(batch: LocalBatch, token: RowToken): Promise<{ committed: boolean }> {
    return this.call("applyBatchChecked", [batch, token]);
  }
  purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    return this.call("purgeScope", [scopeKey, rejectedAt]);
  }
  getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null> {
    return this.call("getChildHead", [rootId, child]);
  }
  getRow(table: string, id: string): Promise<LocalRow | null> {
    return this.call("getRow", [table, id]);
  }
  getRows(keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }> {
    return this.call("getRows", [keys]);
  }
  listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]> {
    return this.call("listRows", filter === undefined ? [table] : [table, filter]);
  }
  listBodiesToPrefetch(limit: number): Promise<string[]> {
    return this.call("listBodiesToPrefetch", [limit]);
  }
  searchIssues(text: string): Promise<LocalRow[]> {
    return this.call("searchIssues", [text]);
  }
  searchDocs(text: string): Promise<LocalRow[]> {
    return this.call("searchDocs", [text]);
  }
  searchNotes(text: string): Promise<LocalRow[]> {
    return this.call("searchNotes", [text]);
  }
  enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void> {
    return this.call("enqueue", optimistic === undefined ? [item] : [item, optimistic]);
  }
  listOutbox(): Promise<OutboxItem[]> {
    return this.call("listOutbox", []);
  }
  removeOutbox(operationId: string): Promise<void> {
    return this.call("removeOutbox", [operationId]);
  }
  bumpAttempts(operationId: string): Promise<number> {
    return this.call("bumpAttempts", [operationId]);
  }
  reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void> {
    return this.call("reject", [item, code, message, rejectedAt]);
  }
  listRejected(): Promise<RejectedItem[]> {
    return this.call("listRejected", []);
  }
  countQueues(): Promise<{ outbox: number; rejected: number }> {
    return this.call("countQueues", []);
  }
  dismissRejected(operationId: string): Promise<void> {
    return this.call("dismissRejected", [operationId]);
  }
  putOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    return this.call("putOfflineDraft", [draft]);
  }
  rebaseOfflineDraft(docId: string, baseContent: unknown): Promise<void> {
    return this.call("rebaseOfflineDraft", [docId, baseContent]);
  }
  getOfflineDraft(docId: string): Promise<OfflineDocDraft | null> {
    return this.call("getOfflineDraft", [docId]);
  }
  listOfflineDrafts(filter?: { scopeKey?: string }): Promise<OfflineDocDraft[]> {
    return this.call("listOfflineDrafts", filter === undefined ? [] : [filter]);
  }
  deleteOfflineDraft(docId: string): Promise<void> {
    return this.call("deleteOfflineDraft", [docId]);
  }
  putOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    return this.call("putOfflineNoteDraft", [draft]);
  }
  rebaseOfflineNoteDraft(noteId: string, baseContent: unknown): Promise<void> {
    return this.call("rebaseOfflineNoteDraft", [noteId, baseContent]);
  }
  getOfflineNoteDraft(noteId: string): Promise<OfflineNoteDraft | null> {
    return this.call("getOfflineNoteDraft", [noteId]);
  }
  listOfflineNoteDrafts(filter?: { scopeKey?: string }): Promise<OfflineNoteDraft[]> {
    return this.call("listOfflineNoteDrafts", filter === undefined ? [] : [filter]);
  }
  deleteOfflineNoteDraft(noteId: string): Promise<void> {
    return this.call("deleteOfflineNoteDraft", [noteId]);
  }
  listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]> {
    return this.call("listPendingHydration", []);
  }
}

/** Calls `method` on `store` with `args`, the way an RPC server dispatches one. */
export function dispatchStoreCall(
  store: ILocalStore,
  method: RpcMethod,
  args: unknown[],
): Promise<unknown> {
  const target = store[method] as (...rest: unknown[]) => Promise<unknown>;
  return target.apply(store, args);
}
