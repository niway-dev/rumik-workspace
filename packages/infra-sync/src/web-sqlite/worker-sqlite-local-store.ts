import type { OfflineDocDraft, OfflineNoteDraft } from "@rumik/domain/repositories";
import { ChangeCoalescer } from "./change-coalescer";
import { WorkerClosedError } from "./errors";
import { deserializeError, tablesChangedBy, type RpcMethod } from "./protocol";
import type { WorkerPortLike } from "./ports";
import { RpcLocalStore } from "./rpc-local-store";
import type { WorkerEvent, WorkerOnlyMethod, WorkerRequest } from "./worker-protocol";

type Pending = {
  method: string;
  args: unknown[];
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export type WorkerSqliteLocalStoreOptions = {
  /** Tables changed by calls that succeeded, coalesced to one batch per frame or sync pass. */
  onChange?: (tables: string[]) => void;
  /** Overrides the frame scheduler (tests). */
  schedule?: (run: () => void) => () => void;
};

/**
 * The leader tab's `ILocalStore`: every call goes to the Dedicated Worker that holds the lock and
 * the OPFS handles, over `postMessage`. A call that succeeded reports the tables it changed, so
 * follower tabs and the leader's own readers re-read only what moved.
 */
export class WorkerSqliteLocalStore extends RpcLocalStore {
  private readonly pending = new Map<number, Pending>();
  private readonly coalescer: ChangeCoalescer;
  private nextId = 1;
  private closed: Error | null = null;

  constructor(
    private readonly port: Pick<WorkerPortLike, "postMessage">,
    options: WorkerSqliteLocalStoreOptions = {},
  ) {
    super();
    this.coalescer = new ChangeCoalescer((tables) => options.onChange?.(tables), options.schedule);
  }

  /** Feeds one worker event in. Returns `true` when it was the answer to a call. */
  handleEvent(event: WorkerEvent): boolean {
    if (event.type !== "result") return false;
    const pending = this.pending.get(event.id);
    if (pending === undefined) return true;
    this.pending.delete(event.id);
    if (event.ok) {
      this.coalescer.add(tablesChangedBy(pending.method, pending.args, event.value));
      pending.resolve(event.value);
    } else {
      pending.reject(deserializeError(event.error));
    }
    return true;
  }

  /** Persists the body read times the worker kept in memory. Best effort, no table changes. */
  flushBodyAccess(): Promise<void> {
    return this.send("flushBodyAccess", []) as Promise<void>;
  }

  /** Replaces a stored doc draft in one statement on the worker; a leader-only write. */
  replaceOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    return this.send("replaceOfflineDraft", [draft]) as Promise<void>;
  }

  /** Replaces a stored note draft in one statement on the worker; a leader-only write. */
  replaceOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    return this.send("replaceOfflineNoteDraft", [draft]) as Promise<void>;
  }

  protected call<T>(method: RpcMethod, args: unknown[]): Promise<T> {
    return this.send(method, args) as Promise<T>;
  }

  clear(): Promise<void> {
    return Promise.reject(
      new Error("clear() is not available over the worker; sign-out wipes the OPFS folders"),
    );
  }

  /** The worker is gone: calls in flight and later calls fail with `error`. */
  fail(error: Error = new WorkerClosedError()): void {
    this.closed ??= error;
    this.coalescer.dispose();
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  private send(method: RpcMethod | WorkerOnlyMethod, args: unknown[]): Promise<unknown> {
    if (this.closed !== null) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, args, resolve, reject });
      const request: WorkerRequest = { type: "call", id, method, args };
      this.port.postMessage(request);
    });
  }
}
