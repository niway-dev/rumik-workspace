// The Dedicated Worker's logic, kept apart from `sqlite.worker.ts` so a test can run it in-process
// with a fake lock manager. It imports no WASM: `openReplica` is handed in and loads it lazily.
import type { ILocalStore, OfflineDocDraft, OfflineNoteDraft } from "@rumik/domain/repositories";
import type { LockManagerLike } from "@rumik/infra-sync";
import {
  CorruptReplicaError,
  dispatchStoreCall,
  isRpcMethod,
  isSqliteFull,
  serializeError,
  WorkerClosedError,
  type RescuedQueue,
  type WorkerEvent,
  type WorkerRequest,
} from "@rumik/infra-sync/web-sqlite";

/** An open replica as the host drives it. */
export type OpenedReplica = {
  store: ILocalStore;
  /** Reads what the replica still holds without closing it; absent only on test fakes. */
  rescueQueue?: () => RescuedQueue;
  /** Persists the body read times kept in memory. */
  flushBodyAccess(): Promise<void>;
  /** Replaces a stored doc draft atomically; absent only on test fakes. */
  replaceOfflineDraft?(draft: OfflineDocDraft): Promise<void>;
  /** Replaces a stored note draft atomically; absent only on test fakes. */
  replaceOfflineNoteDraft?(draft: OfflineNoteDraft): Promise<void>;
  /** Closes the database and pauses the VFS, so the lock can be released with nothing open. */
  shutdown(): Promise<void>;
};

export type OpenReplica = (options: { poolDirectory: string }) => Promise<OpenedReplica>;

/** The part of a `DedicatedWorkerGlobalScope` the host uses. */
export type WorkerScope = {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
};

/**
 * Takes the Web Lock named by the `start` message and only then opens the replica, so the WASM is
 * never loaded by a tab that is not the leader. The lock is held until a `close` request or until
 * the tab terminates the worker; an open failure (a newer schema, no OPFS) reports `failed` and
 * returns, which releases the lock at once so another tab can try.
 */
export function runSqliteWorker(
  scope: WorkerScope,
  deps: { locks: LockManagerLike; openReplica: OpenReplica },
): void {
  const post = (event: WorkerEvent) => scope.postMessage(event);
  let started = false;
  // Set the moment a `close` arrives: calls that come after it must not touch a closing database.
  let closing = false;
  // Set when the replica failed for good: the calls still queued are answered `WorkerClosedError`.
  let abandoned = false;
  let replica: OpenedReplica | null = null;
  let failure: Error | null = null;
  let releaseLock: (() => void) | null = null;
  let resolveOpen: (() => void) | null = null;
  const opened = new Promise<void>((resolve) => {
    resolveOpen = resolve;
  });
  // One call at a time: SQLite is synchronous underneath, and a write must see the one before it.
  let chain: Promise<void> = Promise.resolve();

  /** Closes the database once, whether `giveUp` or a `close` request gets there first. */
  let shutdown: Promise<void> | null = null;
  function shutdownOnce(): Promise<void> {
    shutdown ??= (replica?.shutdown() ?? Promise.resolve()).catch(() => undefined);
    return shutdown;
  }

  async function hold(request: Extract<WorkerRequest, { type: "start" }>): Promise<void> {
    try {
      await deps.locks.request(request.lockName, {}, async () => {
        post({ type: "lock-acquired" });
        try {
          replica = await deps.openReplica({ poolDirectory: request.poolDirectory });
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
          post({ type: "failed", error: serializeError(error) });
          resolveOpen?.();
          // A full or corrupt file stays locked until the tab terminates this worker: freeing the
          // lock would let a follower's worker reopen the same file before the tab's
          // `leader-fallback` broadcast reaches that follower (see `giveUp`).
          if (error instanceof CorruptReplicaError || isSqliteFull(error)) {
            await new Promise<void>((resolve) => {
              releaseLock = resolve;
            });
          }
          return;
        }
        post({ type: "ready" });
        resolveOpen?.();
        await new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        await shutdownOnce();
        post({ type: "closed" });
      });
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error(String(error));
      post({ type: "failed", error: serializeError(error) });
      resolveOpen?.();
    }
  }

  /**
   * The replica cannot be used any more (the disk is full beyond what dropping cached bodies
   * frees, or the file went corrupt while open). The tab gets what the replica still owed the
   * server and the database closes, but the lock stays held: the tab broadcasts `leader-fallback`
   * and terminates the worker, which frees it. Releasing it here would hand it to a follower's
   * worker, which would reopen the same full or corrupt file before the broadcast reaches the
   * follower's page. The tab falls back to memory and a reload resets a corrupt file (spec 5.2).
   * No result is posted for the failing call: the tab fails it with `WorkerClosedError`, which it
   * only replays when it is the user's own write.
   */
  async function rescuedQueue(opened: OpenedReplica): Promise<RescuedQueue> {
    if (opened.rescueQueue !== undefined) return opened.rescueQueue();
    // Test fakes without `rescueQueue`: each list on its own so one damaged table hides nothing.
    const outbox = await opened.store.listOutbox().catch(() => []);
    const rejected = await opened.store.listRejected().catch(() => []);
    const docDrafts = await opened.store.listOfflineDrafts().catch(() => []);
    const noteDrafts = await opened.store.listOfflineNoteDrafts().catch(() => []);
    return { outbox, rejected, docDrafts, noteDrafts };
  }

  async function giveUp(error: unknown): Promise<void> {
    abandoned = true;
    closing = true;
    let queue: Extract<WorkerEvent, { type: "failed" }>["queue"];
    try {
      if (replica !== null) queue = await rescuedQueue(replica);
    } catch {
      // A corrupt file may not even list its outbox; the next open tries to rescue it.
    }
    failure ??= error instanceof Error ? error : new Error(String(error));
    post({
      type: "failed",
      error: serializeError(error),
      ...(queue === undefined ? {} : { queue }),
    });
    await shutdownOnce();
  }

  /**
   * Applies a worker-only draft replacement, refusing on a fake replica that does not expose it
   * rather than silently skipping the write.
   */
  function replaceDraft(
    opened: OpenedReplica,
    method: "replaceOfflineDraft" | "replaceOfflineNoteDraft",
    args: unknown[],
  ): Promise<void> {
    if (method === "replaceOfflineDraft") {
      if (opened.replaceOfflineDraft === undefined) {
        throw new Error("The replica cannot replace a doc draft");
      }
      const [draft] = args as [OfflineDocDraft];
      return opened.replaceOfflineDraft(draft);
    }
    if (opened.replaceOfflineNoteDraft === undefined) {
      throw new Error("The replica cannot replace a note draft");
    }
    const [draft] = args as [OfflineNoteDraft];
    return opened.replaceOfflineNoteDraft(draft);
  }

  function handleCall(request: Extract<WorkerRequest, { type: "call" }>): void {
    if (closing) {
      post({
        type: "result",
        id: request.id,
        ok: false,
        error: serializeError(new WorkerClosedError()),
      });
      return;
    }
    chain = chain.then(async () => {
      await opened;
      if (abandoned) {
        post({
          type: "result",
          id: request.id,
          ok: false,
          error: serializeError(new WorkerClosedError()),
        });
        return;
      }
      try {
        if (replica === null) throw failure ?? new Error("The replica is not open");
        let value: unknown;
        if (request.method === "flushBodyAccess") {
          await replica.flushBodyAccess();
        } else if (
          request.method === "replaceOfflineDraft" ||
          request.method === "replaceOfflineNoteDraft"
        ) {
          await replaceDraft(replica, request.method, request.args);
        } else if (isRpcMethod(request.method)) {
          value = await dispatchStoreCall(replica.store, request.method, request.args);
        } else {
          throw new Error(`Unknown store method: ${String(request.method)}`);
        }
        post({ type: "result", id: request.id, ok: true, value });
      } catch (error) {
        // Body read times are best effort: a full disk must not abandon the replica for them.
        if (request.method === "flushBodyAccess" && isSqliteFull(error)) {
          post({ type: "result", id: request.id, ok: true, value: undefined });
          return;
        }
        if (error instanceof CorruptReplicaError || isSqliteFull(error)) {
          await giveUp(error);
          return;
        }
        post({ type: "result", id: request.id, ok: false, error: serializeError(error) });
      }
    });
  }

  scope.onmessage = (event) => {
    const request = event.data as WorkerRequest;
    switch (request.type) {
      case "start":
        if (started) return;
        started = true;
        void hold(request);
        return;
      case "call":
        handleCall(request);
        return;
      case "close":
        closing = true;
        // After the calls already queued: the database closes with nothing half done.
        chain = chain.then(async () => {
          await opened;
          releaseLock?.();
        });
        return;
    }
  };
}
