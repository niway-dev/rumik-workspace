import type { ILocalStore, OptimisticRows, OutboxItem } from "@rumik/domain/repositories";
import type { BroadcastChannelLike } from "./ports";
import {
  HEARTBEAT_MS,
  PROTOCOL_VERSION,
  enqueueOnce,
  isChannelMessage,
  isRpcMethod,
  message,
  serializeError,
  type RpcMethod,
} from "./protocol";
import { WorkerClosedError } from "./errors";
import { dispatchStoreCall } from "./rpc-local-store";

export type LeaderEndpointOptions = {
  channel: BroadcastChannelLike;
  leaderId: string;
  /** The leader's store: the worker bridge. */
  store: ILocalStore;
  heartbeatMs?: number;
  /** The engine's status, sent to a follower that joins (and again whenever it changes). */
  getStatus?: () => unknown;
  /** A follower asked for a sync round (`nudge-sync`) or wrote through RPC. */
  onFollowerWrite?: () => void;
  /**
   * The leader's pulse: every heartbeat, and every message a follower sends. A hidden tab's timers
   * run as seldom as once a minute, but its messages are not held back.
   */
  onPulse?: () => void;
  /** A follower answered `who-can-sync`: it can reach the server as the member right now. */
  onCanSync?: (tabId: string) => void;
};

/** Methods that change the replica: after one of them succeeds the leader runs a sync round. */
const FOLLOWER_WRITES: ReadonlySet<RpcMethod> = new Set(["enqueue", "dismissRejected"]);

/**
 * The leader tab's side of the channel. Everything here runs on the tab's main thread, never
 * behind the worker: a `ping` and every heartbeat are answered while SQLite is busy with a large
 * batch, which is what keeps a busy leader from looking dead.
 */
export class LeaderEndpoint {
  private readonly channel: BroadcastChannelLike;
  private readonly leaderId: string;
  private readonly store: ILocalStore;
  private readonly timer: ReturnType<typeof setInterval>;
  private ready = false;
  private closed = false;

  constructor(private readonly options: LeaderEndpointOptions) {
    this.channel = options.channel;
    this.leaderId = options.leaderId;
    this.store = options.store;
    this.channel.onmessage = (event) => this.onMessage(event.data);
    this.timer = setInterval(() => this.beat(), options.heartbeatMs ?? HEARTBEAT_MS);
    // The lock is held: followers know a leader is loading, so they wait instead of suspecting it.
    this.channel.postMessage(message("leader-starting", { leaderId: this.leaderId }));
  }

  /** The replica is open: followers may send calls. */
  markReady(): void {
    if (this.closed || this.ready) return;
    this.ready = true;
    this.channel.postMessage(message("leader-ready", { leaderId: this.leaderId }));
  }

  broadcastStoreChanged(tables: string[]): void {
    if (this.closed || tables.length === 0) return;
    this.channel.postMessage(message("store-changed", { leaderId: this.leaderId, tables }));
  }

  broadcastStatus(status: unknown): void {
    if (this.closed) return;
    this.channel.postMessage(message("sync-status", { leaderId: this.leaderId, status }));
  }

  /** Asks which follower could sync in this tab's place (`onCanSync` gets the answers). */
  askWhoCanSync(): void {
    if (this.closed) return;
    this.channel.postMessage(message("who-can-sync", { leaderId: this.leaderId }));
  }

  /**
   * The replica failed for good (`SQLITE_FULL` after the retry, a corrupt file): tell the
   * followers to degrade to memory too, instead of taking the lock and reopening the same file.
   */
  broadcastFallback(reason: "storage-full" | "corrupt"): void {
    if (this.closed) return;
    this.channel.postMessage(message("leader-fallback", { leaderId: this.leaderId, reason }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.channel.onmessage = null;
    this.channel.close();
  }

  private beat(): void {
    if (this.closed) return;
    this.channel.postMessage(message("heartbeat", { leaderId: this.leaderId, ready: this.ready }));
    this.options.onPulse?.();
  }

  private onMessage(data: unknown): void {
    if (this.closed || !isChannelMessage(data)) return;
    if (data.protocolVersion !== PROTOCOL_VERSION) {
      // A tab of another build: tell it, once per message, and ignore the content.
      const tabId = "tabId" in data && typeof data.tabId === "string" ? data.tabId : undefined;
      if (data.type !== "protocol-mismatch" && tabId !== undefined) {
        this.channel.postMessage(message("protocol-mismatch", { to: tabId }));
      }
      return;
    }
    if (data.type === "can-sync") {
      if (data.leaderId === this.leaderId) this.options.onCanSync?.(data.tabId);
      return;
    }
    this.options.onPulse?.();
    switch (data.type) {
      case "hello":
        this.channel.postMessage(
          this.ready
            ? message("leader-ready", { leaderId: this.leaderId })
            : message("leader-starting", { leaderId: this.leaderId }),
        );
        if (this.ready && this.options.getStatus !== undefined) {
          this.broadcastStatus(this.options.getStatus());
        }
        return;
      case "ping":
        this.channel.postMessage(
          message("pong", { pingId: data.pingId, tabId: data.tabId, leaderId: this.leaderId }),
        );
        return;
      case "nudge-sync":
        this.options.onFollowerWrite?.();
        return;
      case "rpc":
        if (this.ready) void this.serve(data.reqId, data.tabId, data.method, data.args);
        return;
      default:
        return;
    }
  }

  private async serve(
    reqId: string,
    tabId: string,
    method: string,
    args: unknown[],
  ): Promise<void> {
    try {
      if (!isRpcMethod(method)) throw new Error(`Unknown store method: ${method}`);
      const value =
        method === "enqueue"
          ? await enqueueOnce(
              this.store,
              args[0] as OutboxItem,
              args[1] as OptimisticRows | undefined,
            )
          : await dispatchStoreCall(this.store, method, args);
      if (this.closed) return;
      this.channel.postMessage(
        message("rpc-result", { reqId, tabId, leaderId: this.leaderId, ok: true, value }),
      );
      if (FOLLOWER_WRITES.has(method)) this.options.onFollowerWrite?.();
    } catch (error) {
      if (this.closed) return;
      // A database that is going away is not an answer: the follower keeps waiting and replays
      // on the next leader, instead of caching `WorkerClosedError` against this one.
      if (error instanceof WorkerClosedError) return;
      this.channel.postMessage(
        message("rpc-result", {
          reqId,
          tabId,
          leaderId: this.leaderId,
          ok: false,
          error: serializeError(error),
        }),
      );
    }
  }
}
