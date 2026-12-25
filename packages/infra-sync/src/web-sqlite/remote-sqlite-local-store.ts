import type { LocalBatch, LocalRow, RowKey, RowToken } from "@rumik/domain/repositories";
import { LeaderChangedError } from "./errors";
import type { BroadcastChannelLike } from "./ports";
import {
  HEARTBEAT_MS,
  MISSED_HEARTBEATS,
  PING_TIMEOUT_MS,
  PROTOCOL_VERSION,
  deserializeError,
  isChannelMessage,
  message,
  type ChannelMessage,
  type RpcMethod,
} from "./protocol";
import { RpcLocalStore } from "./rpc-local-store";

type Pending = {
  reqId: string;
  method: RpcMethod;
  args: unknown[];
  /** The leader this request was last sent to; a different leader gets it again. */
  sentTo: string | null;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/** What a foreign-version message from the leader's side of the channel looks like. */
const LEADER_TYPES: ReadonlySet<string> = new Set([
  "leader-starting",
  "leader-ready",
  "heartbeat",
  "rpc-result",
  "pong",
  "store-changed",
  "sync-status",
  "leader-fallback",
  "who-can-sync",
  "protocol-mismatch",
]);

export type RemoteSqliteLocalStoreOptions = {
  channel: BroadcastChannelLike;
  tabId: string;
  heartbeatMs?: number;
  missedHeartbeats?: number;
  pingTimeoutMs?: number;
  now?: () => number;
  newRequestId?: () => string;
  /** Tables the leader says changed. */
  onStoreChanged?: (tables: string[]) => void;
  /** The leader's `SyncStatus`, mirrored for this tab's UI. */
  onRemoteStatus?: (status: unknown) => void;
  /** The leader's replica failed for good and it runs on memory: this tab must not reopen it. */
  onLeaderFallback?: (reason: "storage-full" | "corrupt") => void;
  /** The leader lost the server: answers whether this tab could sync in its place, right now. */
  canSync?: () => boolean;
  /** The leader beat for {@link MISSED_HEARTBEATS} periods and a direct ping got no answer. */
  onLeaderLost?: () => void;
  /** A leader announced itself, or a different one replaced the last (`ready`: it takes calls). */
  onLeaderSeen?: (leaderId: string, ready: boolean) => void;
  /** The leader (or this tab) speaks another `protocolVersion`; this tab cannot use RPC. */
  onProtocolMismatch?: (theirVersion: number) => void;
};

/**
 * A follower tab's `ILocalStore`: calls travel over the versioned `BroadcastChannel` to the
 * leader, which runs them on its worker.
 *
 * - A call waits for `leader-ready`, however long the leader takes to load the WASM or to apply a
 *   large bootstrap: a busy leader is not a dead one.
 * - A call in flight when a new leader announces itself is sent again, with the same arguments
 *   (so the same `operationId`); the leader treats an `enqueue` it already holds as committed.
 * - Death is judged by heartbeats, not by how long a call takes: after
 *   {@link MISSED_HEARTBEATS} silent periods the store pings the leader once and reports
 *   `onLeaderLost` when nothing answers within {@link PING_TIMEOUT_MS}.
 */
export class RemoteSqliteLocalStore extends RpcLocalStore {
  private readonly pending = new Map<string, Pending>();
  private readonly channel: BroadcastChannelLike;
  private readonly tabId: string;
  private readonly heartbeatMs: number;
  private readonly missedHeartbeats: number;
  private readonly pingTimeoutMs: number;
  private readonly now: () => number;
  private readonly newRequestId: () => string;
  private leaderId: string | null = null;
  private leaderReady = false;
  private countsUnknownTo: string | null = null;
  private lastHeardAt: number;
  private heardSincePing = true;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly liveness: ReturnType<typeof setInterval>;
  private closed = false;
  private requests = 0;

  constructor(private readonly options: RemoteSqliteLocalStoreOptions) {
    super();
    this.channel = options.channel;
    this.tabId = options.tabId;
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.missedHeartbeats = options.missedHeartbeats ?? MISSED_HEARTBEATS;
    this.pingTimeoutMs = options.pingTimeoutMs ?? PING_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.newRequestId = options.newRequestId ?? (() => `${this.tabId}:${++this.requests}`);
    this.lastHeardAt = this.now();
    this.channel.onmessage = (event) => this.onMessage(event.data);
    this.liveness = setInterval(() => this.checkLiveness(), this.heartbeatMs);
    // A leader that is already running answers with its state at once.
    this.channel.postMessage(message("hello", { tabId: this.tabId }));
  }

  /** The leader this tab follows, `null` before any has announced itself. */
  get currentLeaderId(): string | null {
    return this.leaderId;
  }

  /** Asks the leader for a sync round (a follower's engine never runs one). */
  nudgeSync(): void {
    if (this.closed) return;
    this.channel.postMessage(message("nudge-sync", { tabId: this.tabId }));
  }

  clear(): Promise<void> {
    return Promise.reject(
      new Error("clear() is not available over RPC; sign-out wipes the OPFS folders"),
    );
  }

  /**
   * Only the engine reads rows for a checked write, and a follower never runs it. Refusing here
   * keeps these two from ever reaching a leader of an older build that has no such method.
   */
  override getRows(_keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }> {
    return Promise.reject(
      new Error(
        "getRows is not available over RPC; only the leader's engine reads for a checked write",
      ),
    );
  }

  override applyBatchChecked(
    _batch: LocalBatch,
    _token: RowToken,
  ): Promise<{ committed: boolean }> {
    return Promise.reject(
      new Error(
        "applyBatchChecked is not available over RPC; only the leader's engine writes a checked batch",
      ),
    );
  }

  /** Falls back to listing when an older leader lacks the method (see the `countQueues` decision in scoped-sync.md). */
  override async countQueues(): Promise<{ outbox: number; rejected: number }> {
    if (this.countsUnknownTo === null || this.countsUnknownTo !== this.leaderId) {
      try {
        return await super.countQueues();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("Unknown store method")) {
          throw error;
        }
        this.countsUnknownTo = this.leaderId;
      }
    }
    const [outbox, rejected] = await Promise.all([this.listOutbox(), this.listRejected()]);
    return { outbox: outbox.length, rejected: rejected.length };
  }

  /** Stops following: calls in flight fail with `error` so the caller replays them elsewhere. */
  close(error: Error = new LeaderChangedError()): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.liveness);
    if (this.pingTimer !== null) clearTimeout(this.pingTimer);
    this.pingTimer = null;
    this.channel.onmessage = null;
    this.channel.close();
    for (const [reqId, pending] of this.pending) {
      this.pending.delete(reqId);
      pending.reject(error);
    }
  }

  protected call<T>(method: RpcMethod, args: unknown[]): Promise<T> {
    if (this.closed) return Promise.reject(new LeaderChangedError());
    return new Promise<T>((resolve, reject) => {
      const reqId = this.newRequestId();
      const pending: Pending = {
        reqId,
        method,
        args,
        sentTo: null,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      this.pending.set(reqId, pending);
      if (this.leaderReady) this.send(pending);
    });
  }

  private send(pending: Pending): void {
    pending.sentTo = this.leaderId;
    this.channel.postMessage(
      message("rpc", {
        reqId: pending.reqId,
        tabId: this.tabId,
        method: pending.method,
        args: pending.args,
      }),
    );
  }

  private onMessage(data: unknown): void {
    if (this.closed || !isChannelMessage(data)) return;
    if (data.protocolVersion !== PROTOCOL_VERSION) {
      // Another build's leader (or an answer to this tab's calls from one): RPC cannot work.
      if (LEADER_TYPES.has(data.type)) this.options.onProtocolMismatch?.(data.protocolVersion);
      return;
    }
    switch (data.type) {
      case "leader-starting":
        this.heardLeader();
        this.adoptLeader(data.leaderId, false);
        return;
      case "leader-ready":
        this.heardLeader();
        this.adoptLeader(data.leaderId, true);
        return;
      case "heartbeat":
        this.heardLeader();
        this.adoptLeader(data.leaderId, data.ready);
        return;
      case "pong":
        if (data.tabId === this.tabId) this.heardLeader();
        return;
      case "rpc-result":
        if (data.tabId !== this.tabId) return;
        this.heardLeader();
        this.settle(data);
        return;
      case "store-changed":
        this.heardLeader();
        this.options.onStoreChanged?.(data.tables);
        return;
      case "sync-status":
        this.heardLeader();
        this.options.onRemoteStatus?.(data.status);
        return;
      case "leader-fallback":
        // A stale broadcast from a leader this tab no longer follows must not degrade it.
        if (this.leaderId !== null && data.leaderId !== this.leaderId) return;
        this.heardLeader();
        this.options.onLeaderFallback?.(data.reason);
        return;
      case "who-can-sync":
        this.heardLeader();
        if (data.leaderId === this.leaderId && this.options.canSync?.() === true) {
          this.channel.postMessage(
            message("can-sync", { tabId: this.tabId, leaderId: data.leaderId }),
          );
        }
        return;
      default:
        // `hello`, `rpc`, `ping`, `nudge-sync`, `can-sync` are for the leader; same-version `protocol-mismatch`
        // is addressed to someone else.
        return;
    }
  }

  private heardLeader(): void {
    this.lastHeardAt = this.now();
    this.heardSincePing = true;
  }

  private adoptLeader(leaderId: string, ready: boolean): void {
    const changed = leaderId !== this.leaderId;
    if (changed) {
      this.leaderId = leaderId;
      this.leaderReady = false;
    }
    const becameReady = ready && !this.leaderReady;
    if (changed || becameReady) this.options.onLeaderSeen?.(leaderId, ready);
    if (becameReady) {
      this.leaderReady = true;
      // Every call the new leader has not seen goes to it, in the order it was made.
      for (const pending of this.pending.values()) {
        if (pending.sentTo !== leaderId) this.send(pending);
      }
    }
  }

  private settle(result: Extract<ChannelMessage, { type: "rpc-result" }>): void {
    const pending = this.pending.get(result.reqId);
    if (pending === undefined) return;
    this.pending.delete(result.reqId);
    if (result.ok) pending.resolve(result.value);
    else pending.reject(deserializeError(result.error));
  }

  private checkLiveness(): void {
    if (this.closed || this.pingTimer !== null) return;
    if (this.now() - this.lastHeardAt < this.missedHeartbeats * this.heartbeatMs) return;
    this.heardSincePing = false;
    this.channel.postMessage(message("ping", { pingId: this.newRequestId(), tabId: this.tabId }));
    this.pingTimer = setTimeout(() => {
      this.pingTimer = null;
      if (this.closed || this.heardSincePing) return;
      this.options.onLeaderLost?.();
    }, this.pingTimeoutMs);
  }
}
