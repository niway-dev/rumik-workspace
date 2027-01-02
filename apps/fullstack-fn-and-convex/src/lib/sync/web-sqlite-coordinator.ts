import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import type {
  ILocalStore,
  OptimisticRows,
  OutboxItem,
  RejectedItem,
} from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  HEARTBEAT_MS,
  LEGACY_SIGN_OUT_CHANNEL,
  LeaderChangedError,
  LeaderEndpoint,
  PROTOCOL_VERSION,
  RemoteSqliteLocalStore,
  ReplicaRetiredError,
  RpcLocalStore,
  WorkerClosedError,
  WorkerSqliteLocalStore,
  authChannelNameOf,
  deserializeError,
  isSqliteFull,
  restoreQueue,
  dispatchStoreCall,
  enqueueOnce,
  lockNameOf,
  poolDirectoryOf,
  profileKeysOf,
  rpcChannelNameOf,
  type BroadcastChannelLike,
  type ChannelFactory,
  type ProfileKeys,
  type ReplicaProfile,
  type RpcMethod,
  type WorkerEvent,
  type WorkerPortLike,
  type WorkerRequest,
} from "@rumik/infra-sync/web-sqlite";
import { isProfileRetired, isSignOutOf, type MarkerStorageLike } from "./web-sqlite-sign-out";

/**
 * - `candidate`: no leader heard yet; calls wait on the RPC channel.
 * - `follower`: another tab leads; calls go to it over RPC.
 * - `loading`: this tab holds the lock and its worker is loading the WASM.
 * - `leader`: this tab owns the OPFS replica and runs the engine.
 * - `degraded`: no usable replica (private mode, newer schema, dead or foreign leader): an online
 *   `MemoryLocalStore` with a running engine; a queued lock request may still promote the tab.
 * - `suspended`: the page was hidden for good (`pagehide`); `pageshow` re-enters the election.
 * - `retired`: the member signed out. Nothing is read or written any more.
 */
export type CoordinatorRole =
  | "candidate"
  | "follower"
  | "loading"
  | "leader"
  | "degraded"
  | "suspended"
  | "retired";

export type LockRequester = {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
};

export type PageEventsLike = {
  addEventListener(type: "pagehide" | "pageshow", listener: (event: unknown) => void): void;
  removeEventListener(type: "pagehide" | "pageshow", listener: (event: unknown) => void): void;
};

/** How long the leader must be unable to sync, without a break, before it hands the lead over. */
export const HANDOVER_GRACE_MS = 5_000;
/** At most one `who-can-sync` per this long, however many messages the followers send. */
const ASK_INTERVAL_MS = 1_000;
/** How long a tab that can sync shows "syncing" for a leader that cannot, before it says so. */
const HANDOVER_PATIENCE_MS = 20_000;
/** How long a leader must be failing before a visible tab syncs in its place: just past the grace. */
const COVER_AFTER_MS = 6_000;
/** How long a leader that lets go waits for its round, which may hang on a dead connection. */
const ROUND_TIMEOUT_MS = 2_000;

export type WebSqliteCoordinatorOptions = {
  profile: ReplicaProfile;
  /** Spawns a Dedicated Worker running `sqlite.worker.ts`. */
  createWorker: () => WorkerPortLike;
  createChannel?: ChannelFactory;
  /** `localStorage`; it holds the `retired` marker. */
  storage?: MarkerStorageLike | null;
  /** `window`; `pagehide` ends the tab's part, `pageshow` with `persisted` re-enters the election. */
  pageEvents?: PageEventsLike | null;
  tabId?: string;
  heartbeatMs?: number;
  /** The caller no longer wants this replica (its mount was replaced): open nothing. */
  isCancelled?: () => boolean;
  /**
   * Whether this tab can reach the server as the member right now: it has an identity and an open
   * connection. Read when it matters, never cached, so it must answer from live state. Without it
   * the tab neither hands the lead over nor offers to take it.
   */
  canSync?: () => boolean;
  /** Whether the member is looking at this tab. Default: the document's visibility. */
  isVisible?: () => boolean;
  /** Called with the reason when this tab falls back to memory. */
  onDegraded?: (reason: DegradeReason, error?: unknown) => void;
  onUnrecovered?: () => void;
  /** How long `close()` waits for the worker to close its database. Default 2 s. */
  closeTimeoutMs?: number;
};

/** What the coordinated engine adds for `ReplicaReader` (`ReaderEngine.subscribeTables`). */
type ReaderEngineExtension = {
  subscribeTables(listener: (tables: readonly string[]) => void): () => void;
};

/**
 * Why a tab runs on memory. `storage-full` and `corrupt` are the replica failing for good while it
 * was open: the worker hands over what the outbox still held and the tab keeps working online
 * (docs/features/scoped-sync.md#decisions).
 */
export type DegradeReason =
  | "open-failed"
  | "leader-lost"
  | "protocol-mismatch"
  | "worker-error"
  | "storage-full"
  | "corrupt";

/** The retired replica: every call fails, nothing is read or written. */
class RetiredStore extends RpcLocalStore {
  protected call<T>(): Promise<T> {
    return Promise.reject(new ReplicaRetiredError());
  }
  clear(): Promise<void> {
    return Promise.reject(new ReplicaRetiredError());
  }
}

/** The fallback store; it remembers each queued write's optimistic row for a later migration. */
class FallbackStore extends MemoryLocalStore {
  readonly optimistic = new Map<string, OptimisticRows>();

  override async enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void> {
    await super.enqueue(item, optimistic);
    if (optimistic !== undefined) this.optimistic.set(item.operationId, optimistic);
  }

  override async removeOutbox(operationId: string): Promise<void> {
    await super.removeOutbox(operationId);
    this.optimistic.delete(operationId);
  }

  override async reject(
    item: OutboxItem,
    code: string,
    message: string,
    rejectedAt: number,
  ): Promise<void> {
    await super.reject(item, code, message, rejectedAt);
    this.optimistic.delete(item.operationId);
  }
}

const isReplayable = (error: unknown): boolean =>
  error instanceof LeaderChangedError || error instanceof WorkerClosedError;

/**
 * Calls the user made, which survive a reset to a fresh `FallbackStore`: the write is replayed
 * there, under the same `operationId`. Everything else comes from a sync round or a reader that is
 * bound to the replica that is gone.
 */
const USER_MUTATIONS: ReadonlySet<RpcMethod> = new Set(["enqueue", "dismissRejected"]);

/**
 * The store a tab's engine and readers use. It forwards to whichever store the tab has right now
 * (RPC to the leader, the worker, memory) and waits while there is none. A call that fails because
 * the leader or the worker went away is replayed on the next store with the same arguments, so the
 * same `operationId`; an `enqueue` the new store already holds counts as done.
 *
 * Moving between the leader's worker and an RPC client keeps the same database, so every call is
 * replayed. A switch to a fresh `FallbackStore` starts an empty one: only the user's own writes
 * (`USER_MUTATIONS`) are replayed there. A sync round's write (`applyBatch` that advances a
 * cursor, `setAccessState`, ...) or read fails with `WorkerClosedError` instead, so the stale round
 * ends and the new engine bootstraps the fallback from scratch; replaying a cursor onto an empty
 * store would make the engine skip that scope's bootstrap for the rest of the session.
 */
class SwitchableStore extends RpcLocalStore {
  private backend: ILocalStore | null = null;
  private waiters: (() => void)[] = [];
  private lost = false;
  /** Moves when the engine is detached: a round's call from before is never sent again. */
  private engineTurn = 0;

  constructor(private readonly onSwitched: () => void = () => undefined) {
    super();
  }

  set(next: ILocalStore | null): void {
    this.backend = next;
    if (next === null) return;
    this.lost = false;
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
    this.onSwitched();
  }

  get current(): ILocalStore | null {
    return this.backend;
  }

  /**
   * The replica the in-flight calls are bound to is gone and no store is in place yet: calls that
   * are not the user's own writes fail at once instead of parking, so the engine's round ends.
   * Cleared by the next `set` of a store.
   */
  markLost(): void {
    this.lost = true;
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }

  /** The engine was detached: its round's calls must not reach the replica of another tab. */
  endEngineTurn(): void {
    this.engineTurn += 1;
  }

  private async next(after: ILocalStore | null, method: RpcMethod): Promise<ILocalStore> {
    for (;;) {
      if (this.lost && !USER_MUTATIONS.has(method)) throw new WorkerClosedError();
      if (this.backend !== null && this.backend !== after) return this.backend;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  protected call<T>(method: RpcMethod, args: unknown[]): Promise<T> {
    return this.send(method, args);
  }

  async send<T>(method: RpcMethod, args: unknown[], fromRound = false): Promise<T> {
    let replay = false;
    let failed: ILocalStore | null = null;
    const turn = this.engineTurn;
    for (;;) {
      const backend = await this.next(failed, method);
      if (fromRound && turn !== this.engineTurn) throw new WorkerClosedError();
      // A different database: what this call was part of (a sync round, a read) is over.
      if (
        failed !== null &&
        backend instanceof FallbackStore &&
        !(failed instanceof FallbackStore) &&
        !USER_MUTATIONS.has(method)
      ) {
        throw new WorkerClosedError();
      }
      try {
        if (replay && method === "enqueue") {
          await enqueueOnce(backend, args[0] as OutboxItem, args[1] as OptimisticRows | undefined);
          return undefined as T;
        }
        return (await dispatchStoreCall(backend, method, args)) as T;
      } catch (error) {
        if (!isReplayable(error)) throw error;
        replay = true;
        failed = backend;
      }
    }
  }

  clear(): Promise<void> {
    return Promise.reject(
      new Error("clear() is not available here; sign-out wipes the OPFS folders"),
    );
  }
}

/** The same store for the engine's rounds, whose calls end with the round (`endEngineTurn`). */
class RoundStore extends RpcLocalStore {
  constructor(private readonly switcher: SwitchableStore) {
    super();
  }
  protected call<T>(method: RpcMethod, args: unknown[]): Promise<T> {
    return this.switcher.send(method, args, true);
  }
  clear(): Promise<void> {
    return this.switcher.clear();
  }
}

/**
 * Decides, per tab, who owns the OPFS replica of one member in one workspace (spec section 4).
 *
 * Every tab spawns a worker that queues for `rumik-sqlite:<profileKey>`. The tab whose worker is
 * granted the lock is the leader: it opens OPFS, runs `engine.start()` and answers the other
 * tabs' RPC. The others are followers: their store is an RPC client of the leader, and their engine
 * runs only while they cover for a leader that cannot sync. Use `coordinator.store` to build the
 * engine, then `attachEngine` and hand the returned engine to the UI.
 */
export class WebSqliteCoordinator {
  readonly store: ILocalStore;
  /** For the engine's `roundStore`: a call of an abandoned round never reaches the next replica. */
  readonly roundStore: ILocalStore;
  // A store in place means every reader must read again, whatever table the old one last named.
  private readonly switcher = new SwitchableStore(() => this.notifyChanged(["*"]));
  private readonly roleListeners = new Set<() => void>();
  private readonly changeListeners = new Set<(tables: string[]) => void>();
  private readonly engineListeners = new Set<() => void>();
  private readonly authChannels: BroadcastChannelLike[] = [];
  private readonly tabId: string;
  private readonly createChannel: ChannelFactory;
  private readonly storage: MarkerStorageLike | null;
  private readonly heartbeatMs: number;
  private currentRole: CoordinatorRole = "candidate";
  private worker: WorkerPortLike | null = null;
  private workerStore: WorkerSqliteLocalStore | null = null;
  private remote: RemoteSqliteLocalStore | null = null;
  private endpoint: LeaderEndpoint | null = null;
  private fallback: FallbackStore | null = null;
  private engine: SyncEngine | null = null;
  private engineWanted = false;
  private engineRunning = false;
  /** A reset onto the fallback waits for the old round to end; the engine must not start before. */
  private engineResetting = false;
  private resetToken = 0;
  private unsubscribeEngine: (() => void) | null = null;
  private remoteStatus: SyncStatus | null = null;
  private lastBroadcastStatus = "";
  private generation = 0;
  private closing: (() => void) | null = null;
  private closePromise: Promise<void> | null = null;
  private engineBeforeSuspend = false;
  /**
   * Since when this tab has been unable to sync; `null` while it can. It starts at the opening, so
   * a tab whose first token is still on its way gets the whole grace, and it is kept across roles:
   * a tab that was already unable as a follower hands the lead on at once if the lock reaches it.
   */
  private unableSince: number | null = Date.now();
  private askedAt = Number.NEGATIVE_INFINITY;
  /** The handover in progress, while this tab still holds the lock. */
  private handover: Promise<void> | null = null;
  /** The leader's status as this tab shows it (see `showRemoteStatus`). */
  private shownStatus: SyncStatus | null = null;
  private patience: ReturnType<typeof setTimeout> | null = null;
  private patienceOver = false;
  /** Since when the leader has reported that it cannot reach the server as the member. */
  private leaderFailingSince: number | null = null;
  private coverTimer: ReturnType<typeof setInterval> | null = null;
  /** This follower runs its own engine over the leader's replica (see `considerCover`). */
  private covering = false;
  private readonly onPageHide = () => this.suspend();
  private readonly onPageShow = (event: unknown) => {
    if ((event as { persisted?: boolean }).persisted === true) this.resume();
  };

  private constructor(
    private readonly options: WebSqliteCoordinatorOptions,
    private readonly keys: ProfileKeys,
  ) {
    this.store = this.switcher;
    this.roundStore = new RoundStore(this.switcher);
    this.tabId = options.tabId ?? crypto.randomUUID();
    this.createChannel =
      options.createChannel ??
      ((name) => new BroadcastChannel(name) as unknown as BroadcastChannelLike);
    this.storage = options.storage ?? null;
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  }

  /**
   * Starts the election for `profile`. Rejects with {@link ReplicaRetiredError} when this member
   * signed out of this browser and nothing has lifted the marker.
   */
  static async open(options: WebSqliteCoordinatorOptions): Promise<WebSqliteCoordinator> {
    const keys = await profileKeysOf(options.profile);
    if (isProfileRetired(options.storage ?? null, keys.userHash)) throw new ReplicaRetiredError();
    // The hash is async: a mount replaced meanwhile must not spawn a worker, take the lock or
    // create the OPFS folder that a revoked-workspace wipe is about to delete.
    if (options.isCancelled?.() === true) throw new ReplicaRetiredError();
    const coordinator = new WebSqliteCoordinator(options, keys);
    try {
      coordinator.listenForSignOut();
      options.pageEvents?.addEventListener("pagehide", coordinator.onPageHide);
      options.pageEvents?.addEventListener("pageshow", coordinator.onPageShow);
      coordinator.enterElection();
    } catch (error) {
      // A worker that cannot be created must not leave channels, listeners or timers behind.
      options.pageEvents?.removeEventListener("pagehide", coordinator.onPageHide);
      options.pageEvents?.removeEventListener("pageshow", coordinator.onPageShow);
      coordinator.teardown(new ReplicaRetiredError());
      coordinator.closeAuthChannels();
      throw error;
    }
    return coordinator;
  }

  get role(): CoordinatorRole {
    return this.currentRole;
  }

  /** The coordinator's own tab id, used as `leaderId` while it leads. */
  get id(): string {
    return this.tabId;
  }

  subscribeRole(listener: () => void): () => void {
    this.roleListeners.add(listener);
    return () => this.roleListeners.delete(listener);
  }

  /** Tables that changed in the replica: the leader's own writes, a follower's, or the leader's. */
  subscribeStoreChanged(listener: (tables: string[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /**
   * Wraps `engine` (built over `this.store`) for the UI. The leader and a degraded tab run it; a
   * follower mirrors the leader's status and leaves sync rounds to it, except while it covers for a
   * leader that cannot sync. Its subscribers are also told about every `store-changed`, so a
   * `ReplicaReader` re-reads in every tab.
   */
  attachEngine(engine: SyncEngine): SyncEngine {
    this.engine = engine;
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = engine.subscribe(() => {
      this.broadcastStatus();
      // A memory store reports no `store-changed`: any engine event may have changed its rows.
      if (this.currentRole === "degraded") this.notifyChanged(["*"]);
      this.notifyEngineListeners();
    });
    const coordinated: SyncEngine & ReaderEngineExtension = {
      ...engine,
      start: () => {
        this.engineWanted = true;
        this.applyEngine();
      },
      stop: () => {
        this.engineWanted = false;
        this.applyEngine();
      },
      syncOnce: () => {
        this.considerCover();
        if (this.runsEngine()) return engine.syncOnce();
        this.remote?.nudgeSync();
        return Promise.resolve();
      },
      // The leader starts a sync pass when the follower's `enqueue` reaches it.
      write: (input) => engine.write(input),
      getStatus: () =>
        this.runsEngine() ? engine.getStatus() : (this.shownStatus ?? engine.getStatus()),
      subscribe: (listener) => {
        this.engineListeners.add(listener);
        return () => this.engineListeners.delete(listener);
      },
      // Table-scoped refreshes for `ReplicaReader`: it re-reads only the keys a table event names.
      subscribeTables: (listener) => this.subscribeStoreChanged((tables) => listener(tables)),
    };
    return coordinated;
  }

  /** Persists the body read times the leader's worker keeps in memory. A no-op elsewhere. */
  async flushBodyAccess(): Promise<void> {
    await this.workerStore?.flushBodyAccess().catch(() => undefined);
  }

  /** Stops the engine, closes the database and lets go of the lock. */
  close(): Promise<void> {
    this.closePromise ??= this.closeNow();
    return this.closePromise;
  }

  private async closeNow(): Promise<void> {
    if (this.currentRole === "retired") return;
    this.engineWanted = false;
    this.applyEngine();
    // A handover already closes the replica; it does not rejoin the election once this one waits.
    await this.handover;
    const worker = this.worker;
    if (this.currentRole === "leader" && worker !== null) {
      // Followers' calls stop being answered, so they wait and replay on the next leader instead
      // of reaching a database that is closing.
      this.endpoint?.close();
      this.endpoint = null;
      // A request that hangs on a dead connection must not keep the lock from the other tabs.
      await within(this.engine?.idle() ?? Promise.resolve(), ROUND_TIMEOUT_MS);
      // The idle wait is long enough for the worker to fail or for the tab to be suspended or
      // retired: a worker that is gone has nothing to close, and posting to it only waits out the
      // timeout.
      if (this.worker === worker && this.currentRole === "leader") {
        this.detachEngine();
        await this.closeWorker(worker);
      }
    }
    // `retire()` may have finished while this close waited; TypeScript narrowed the role above.
    if ((this.currentRole as CoordinatorRole) === "retired") return;
    this.teardown(new LeaderChangedError());
    this.options.pageEvents?.removeEventListener("pagehide", this.onPageHide);
    this.options.pageEvents?.removeEventListener("pageshow", this.onPageShow);
    this.closeAuthChannels();
    this.switcher.set(new RetiredStore());
    this.setRole("retired");
  }

  /** Asks the worker to close its database and free the lock, and waits for it, within a limit. */
  private async closeWorker(worker: WorkerPortLike): Promise<void> {
    const closed = new Promise<void>((resolve) => {
      this.closing = resolve;
    });
    worker.postMessage({ type: "close" } satisfies WorkerRequest);
    await within(closed, this.options.closeTimeoutMs ?? 2000);
  }

  /** Another tab or this one signed the member out: stop everything and let go of the worker. */
  async retire(): Promise<void> {
    if (this.currentRole === "retired") return;
    this.engineWanted = false;
    this.applyEngine();
    this.teardown(new ReplicaRetiredError());
    this.options.pageEvents?.removeEventListener("pagehide", this.onPageHide);
    this.options.pageEvents?.removeEventListener("pageshow", this.onPageShow);
    this.closeAuthChannels();
    this.fallback = null;
    this.switcher.set(new RetiredStore());
    this.setRole("retired");
  }

  // ---- election -------------------------------------------------------------------------------

  private enterElection(): void {
    const generation = ++this.generation;
    const { userHash, wsHash, profileKey } = this.keys;
    const channel = this.createChannel(rpcChannelNameOf(profileKey));
    this.remote = new RemoteSqliteLocalStore({
      channel,
      tabId: this.tabId,
      heartbeatMs: this.heartbeatMs,
      onStoreChanged: (tables) => this.notifyStoreChanged(tables),
      onRemoteStatus: (status) => {
        // A leader whose engine is not attached yet has none to report.
        this.remoteStatus = (status as SyncStatus | undefined) ?? null;
        this.watchLeaderFailure();
        this.showRemoteStatus();
        this.notifyEngineListeners();
      },
      // Only a tab whose worker queues for the lock can be handed the lead.
      canSync: () => this.currentRole === "follower" && this.worker !== null && this.checkCanSync(),
      onLeaderSeen: (_leaderId, ready) => {
        if (this.currentRole === "candidate" && ready) this.setRole("follower");
      },
      onLeaderLost: () => {
        if (generation === this.generation) this.degrade("leader-lost");
      },
      // The leader's replica failed for good. This tab must not take the lock and reopen the same
      // full or corrupt file, nor duplicate the outbox the leader rescued: it releases its queued
      // worker and runs on memory too.
      onLeaderFallback: (reason) => {
        if (generation === this.generation) this.degrade(reason, undefined, true);
      },
      onProtocolMismatch: (theirVersion) => {
        // A newer build leads: this older tab stops queuing, so it never takes over from it. An
        // older leader is only waited out: this newer tab keeps its place in the queue.
        if (generation === this.generation) {
          this.degrade("protocol-mismatch", undefined, theirVersion > PROTOCOL_VERSION);
        }
      },
    });
    // A fallback store that survived a suspend keeps serving until the election decides.
    this.switcher.set(this.fallback ?? this.remote);
    this.setRole(this.fallback === null ? "candidate" : "degraded");

    const worker = this.options.createWorker();
    this.worker = worker;
    worker.onmessage = (event) => {
      if (generation === this.generation) this.onWorkerEvent(event.data as WorkerEvent);
    };
    worker.onerror = () => {
      if (generation === this.generation) this.onWorkerCrashed();
    };
    worker.postMessage({
      type: "start",
      lockName: lockNameOf(userHash, wsHash),
      poolDirectory: poolDirectoryOf(userHash, wsHash),
    } satisfies WorkerRequest);
  }

  private onWorkerEvent(event: WorkerEvent): void {
    if (this.workerStore?.handleEvent(event) === true) return;
    switch (event.type) {
      case "lock-acquired":
        this.promote();
        return;
      case "ready":
        if (event.unrecovered) this.options.onUnrecovered?.();
        void this.onReplicaOpen();
        return;
      case "failed":
        this.onOpenFailed(event);
        return;
      case "closed":
        this.closing?.();
        this.closing = null;
        return;
      default:
        return;
    }
  }

  /** The worker holds the lock: this tab leads from now on, once the replica is open. */
  private promote(): void {
    const worker = this.worker;
    if (worker === null || this.currentRole === "retired" || this.currentRole === "suspended")
      return;
    // The marker is checked on every promotion path: a sign-out that raced this grant wins.
    if (isProfileRetired(this.storage, this.keys.userHash)) {
      void this.retire();
      return;
    }
    this.endCoverWatch();
    if (this.remote !== null) {
      this.remote.close(new LeaderChangedError());
      this.remote = null;
      // Calls wait until the replica is open; a degraded tab keeps serving from memory instead.
      if (this.switcher.current !== this.fallback) this.switcher.set(null);
    }
    const store = new WorkerSqliteLocalStore(worker, {
      onChange: (tables) => this.onLocalChange(tables),
    });
    this.workerStore = store;
    this.endpoint = new LeaderEndpoint({
      channel: this.createChannel(rpcChannelNameOf(this.keys.profileKey)),
      leaderId: this.tabId,
      store,
      heartbeatMs: this.heartbeatMs,
      getStatus: () => this.engine?.getStatus(),
      onFollowerWrite: () => {
        if (this.runsEngine() && !this.engineResetting) void this.engine?.syncOnce();
      },
      onPulse: () => this.considerHandover(),
      onCanSync: () => {
        if (this.handoverDue()) this.handOver();
      },
    });
    this.setRole("loading");
    // A degraded tab's engine stops here: it must not run on memory while the replica opens.
    this.applyEngine();
  }

  private async onReplicaOpen(): Promise<void> {
    const store = this.workerStore;
    const endpoint = this.endpoint;
    if (store === null || endpoint === null) return;
    const generation = this.generation;
    const stale = () => generation !== this.generation || this.currentRole === "retired";
    if (this.fallback !== null) {
      // A sync pass that started on the memory store finishes there, before its items move: the
      // switcher still points at the memory store, so the round is not parked on a gate.
      await this.engine?.idle().catch(() => undefined);
      if (stale()) return;
      this.switcher.set(null);
      try {
        await migrateFallback(this.fallback, store);
        this.fallback = null;
      } catch (error) {
        if (stale()) return;
        // The items stay queued in memory; the next promotion tries again.
        console.warn("Queued changes could not move into the replica", error);
        this.degrade("open-failed", error);
        return;
      }
    }
    if (generation !== this.generation || this.currentRole === "retired") return;
    this.switcher.set(store);
    endpoint.markReady();
    this.setRole("leader");
    this.applyEngine();
    void this.engine?.syncOnce();
    this.considerHandover();
  }

  // ---- handover ---------------------------------------------------------------------------------

  /** Asks `canSync` and keeps since when the answer has been no. */
  private checkCanSync(): boolean {
    const able = this.options.canSync?.() ?? false;
    if (able) this.unableSince = null;
    else this.unableSince ??= Date.now();
    return able;
  }

  private handoverDue(): boolean {
    if (this.options.canSync === undefined || this.currentRole !== "leader") return false;
    if (this.checkCanSync() || this.unableSince === null) return false;
    return Date.now() - this.unableSince >= HANDOVER_GRACE_MS;
  }

  /**
   * The leader looks at itself on every pulse. While it cannot sync it asks who can, from the first
   * moment: the answers only count after the grace, but the question makes the followers that
   * cannot either start their own count.
   */
  private considerHandover(): void {
    if (this.options.canSync === undefined || this.currentRole !== "leader") return;
    if (this.checkCanSync() || this.handover !== null) return;
    if (Date.now() - this.askedAt < ASK_INTERVAL_MS) return;
    this.askedAt = Date.now();
    this.endpoint?.askWhoCanSync();
  }

  /**
   * Another tab can sync and this one cannot: close the replica, free the lock and queue again at
   * the back. The lock is granted in order, so it may pass through other tabs that cannot sync;
   * each one hands it on. It only ever happens because a tab that can sync answered, so with none
   * the leader stays, and two tabs never trade the lead back and forth.
   */
  private handOver(): void {
    if (this.handover !== null || this.closePromise !== null) return;
    const handover = this.handOverNow().finally(() => {
      if (this.handover === handover) this.handover = null;
    });
    this.handover = handover;
  }

  private async handOverNow(): Promise<void> {
    const worker = this.worker;
    const generation = this.generation;
    const over = () => generation !== this.generation || this.handover === null;
    if (worker === null) return;
    // Followers' calls stop being answered: they wait and are sent again to the next leader.
    this.endpoint?.close();
    this.endpoint = null;
    const engine = this.engine;
    if (this.engineRunning) {
      this.engineRunning = false;
      engine?.stop();
    }
    await within(engine?.idle() ?? Promise.resolve(), ROUND_TIMEOUT_MS);
    // A suspend, a sign-out or a failed replica meanwhile already let go of this worker.
    if (over()) return;
    this.detachEngine();
    await this.closeWorker(worker);
    if (over()) return;
    this.releaseElection(new LeaderChangedError());
    // `close()` waits for this handover and has nothing left to queue for.
    if (this.closePromise !== null) return;
    this.remoteStatus = null;
    this.showRemoteStatus();
    this.enterElection();
  }

  /**
   * The replica failed while it was being handed over: there is nothing left to hand, and this tab
   * runs its engine on memory. Returns whether a handover was under way.
   */
  private abandonHandover(): boolean {
    if (this.handover === null) return false;
    this.handover = null;
    this.detachEngine();
    this.closing?.();
    this.closing = null;
    return true;
  }

  // ---- covering for a leader that cannot sync ---------------------------------------------------

  /** Follows how long the leader has been failing; only a finished round ends it. */
  private watchLeaderFailure(): void {
    const status = this.remoteStatus;
    if (status === null || status.state === "idle") {
      this.endCoverWatch();
      return;
    }
    if (status.state !== "offline" && status.errorCode !== "UNAUTHENTICATED") return;
    this.leaderFailingSince ??= Date.now();
    this.coverTimer ??= setInterval(() => this.considerCover(), this.heartbeatMs);
  }

  /**
   * A leader that cannot sync should hand over, but a tab loaded before the handover existed never
   * does, and no other tab can take its lock or its open file. It still answers store calls, so the
   * tab the member is looking at runs its own engine over them. Two visible tabs may both do it:
   * the server replays an `operationId` it knows, and pulled rows are written with checked batches.
   */
  private considerCover(): void {
    const isFollower = this.currentRole === "follower";
    const visible = this.isVisible();
    if (this.covering) {
      // A tab that goes out of sight first finishes what it was sending.
      const finished = this.engine?.getStatus().state === "idle";
      if (!isFollower || !this.checkCanSync() || (!visible && finished)) this.endCover();
      return;
    }
    if (!isFollower || !visible || !this.engineWanted || this.leaderFailingSince === null) return;
    if (!this.checkCanSync() || Date.now() - this.leaderFailingSince < COVER_AFTER_MS) return;
    this.covering = true;
    this.applyEngine();
    void this.engine?.syncOnce();
  }

  private endCover(): void {
    if (!this.covering) return;
    this.covering = false;
    // Its round is over wherever it is: a push that landed is replayed by its `operationId`.
    this.detachEngine();
    this.applyEngine();
  }

  /** The leader recovered, changed or is gone. */
  private endCoverWatch(): void {
    if (this.coverTimer !== null) clearInterval(this.coverTimer);
    this.coverTimer = null;
    this.leaderFailingSince = null;
    this.endCover();
  }

  private isVisible(): boolean {
    if (this.options.isVisible !== undefined) return this.options.isVisible();
    return typeof document === "undefined" || document.visibilityState === "visible";
  }

  /**
   * What a follower shows of the leader's status. A tab that can sync itself does not repeat that
   * the leader is offline or signed out: the lead is about to move here, so it shows "syncing"
   * until it does, or until the wait is long enough that the member must know.
   */
  private showRemoteStatus(): void {
    const status = this.remoteStatus;
    const failing =
      status !== null && (status.state === "offline" || status.errorCode === "UNAUTHENTICATED");
    if (!failing || !this.checkCanSync()) {
      // A leader that starts its next attempt is not one that recovered.
      if (status === null || status.state === "idle") this.endPatience();
      this.shownStatus = status;
      return;
    }
    if (this.patienceOver) {
      this.shownStatus = status;
      return;
    }
    const { errorCode: _hidden, ...rest } = status;
    this.shownStatus = { ...rest, state: "syncing" };
    this.patience ??= setTimeout(() => {
      this.patience = null;
      this.patienceOver = true;
      this.showRemoteStatus();
      this.notifyEngineListeners();
    }, HANDOVER_PATIENCE_MS);
  }

  private endPatience(): void {
    if (this.patience !== null) clearTimeout(this.patience);
    this.patience = null;
    this.patienceOver = false;
  }

  private onOpenFailed(event: Extract<WorkerEvent, { type: "failed" }>): void {
    const error = deserializeError(event.error);
    const reason: DegradeReason = isSqliteFull(error)
      ? "storage-full"
      : error.name === "CorruptReplicaError"
        ? "corrupt"
        : "open-failed";
    const { queue } = event;
    if ((queue?.unreadable?.length ?? 0) > 0) this.options.onUnrecovered?.();
    const handingOver = this.abandonHandover();
    // The followers queue for the lock this worker is about to release: tell them the file is
    // unusable before they take it, so no tab reopens it or queues the rescued outbox twice.
    if (reason === "storage-full" || reason === "corrupt") this.endpoint?.broadcastFallback(reason);
    const nothingToRescue =
      queue === undefined ||
      (queue.outbox.length === 0 &&
        queue.rejected.length === 0 &&
        (queue.docDrafts?.length ?? 0) === 0 &&
        (queue.noteDrafts?.length ?? 0) === 0);
    if (nothingToRescue) {
      // The worker returned from its lock callback, so the lock is already free for another tab.
      this.degrade(reason, error, false, handingOver);
      return;
    }
    // A replica that failed while open hands over what it still owed the server and its offline
    // drafts: it moves into memory before the engine runs there, so a write or draft the user made
    // is kept, not stranded.
    // The worker already refuses calls and let go of the lock: stop answering followers (they
    // would get `WorkerClosedError` for a call that only the next leader can serve) and park this
    // tab's own calls until the fallback is in place, before the queue moves over.
    this.endpoint?.close();
    this.endpoint = null;
    // The round in flight is bound to this replica: its calls fail from now on, the user's own
    // writes park until the fallback holds the rescued queue.
    this.switcher.markLost();
    this.workerStore?.fail(new WorkerClosedError());
    this.workerStore = null;
    this.switcher.set(null);
    const generation = this.generation;
    this.fallback ??= new FallbackStore();
    const fallback = this.fallback;
    void restoreQueue(fallback, queue)
      .catch((error: unknown) => {
        console.warn("The replica's queued changes could not be rescued into memory", error);
        return 0;
      })
      .then(() => {
        if (generation !== this.generation) return;
        this.degrade(reason, error, false, handingOver);
      });
  }

  private onWorkerCrashed(): void {
    if (this.currentRole === "retired" || this.currentRole === "suspended") return;
    this.degrade("worker-error");
  }

  /**
   * The replica cannot be used: keep working online on an in-memory store. After an open failure or
   * a worker crash the tab lets go of the lock and does not queue for it again; after a lost
   * leader or a protocol mismatch its lock request stays queued, and a later grant promotes it.
   */
  private degrade(
    reason: DegradeReason,
    error?: unknown,
    releaseLock = false,
    handingOver = false,
  ): void {
    if (this.currentRole === "retired" || this.currentRole === "suspended") return;
    this.endCoverWatch();
    // A handover had stopped the engine: it starts again here, and nothing else would run a round.
    const restarts = this.abandonHandover() || handingOver;
    // The engine runs on a replica that is going away: its round ends on that replica, and a new
    // one bootstraps the memory store (see `resetEngineOnFallback`).
    const resetEngine =
      this.engine !== null &&
      this.engineRunning &&
      !(this.switcher.current instanceof FallbackStore);
    this.fallback ??= new FallbackStore();
    if (resetEngine) this.switcher.markLost();
    this.remote?.close(new LeaderChangedError());
    this.remote = null;
    const losesWorker =
      reason === "open-failed" ||
      reason === "worker-error" ||
      reason === "storage-full" ||
      reason === "corrupt";
    if (releaseLock || losesWorker) {
      this.generation += 1;
      this.endpoint?.close();
      this.endpoint = null;
      this.workerStore?.fail(new WorkerClosedError());
      this.workerStore = null;
      this.worker?.terminate();
      this.worker = null;
    }
    this.setRole("degraded");
    if (resetEngine) this.resetEngineOnFallback(this.fallback);
    else this.switcher.set(this.fallback);
    this.applyEngine();
    if (restarts && this.engineRunning) void this.engine?.syncOnce();
    this.options.onDegraded?.(reason, error);
  }

  /**
   * The leader's replica died while its engine ran. The fallback is an empty database: the engine
   * stops, the round in flight ends on the failed calls (`SwitchableStore` refuses them), and only
   * then the fallback is mounted, the engine starts again and runs a round that bootstraps every
   * scope and pushes the rescued outbox. Starting earlier would let the old round's remaining calls
   * write cursors into the empty store, which the next round reads as "bootstrapped".
   */
  private resetEngineOnFallback(fallback: FallbackStore): void {
    const engine = this.engine;
    if (engine === null) return;
    const token = ++this.resetToken;
    this.engineResetting = true;
    this.engineRunning = false;
    engine.stop();
    void engine.idle().then(() => {
      if (token !== this.resetToken) return;
      this.engineResetting = false;
      // A close, sign-out or suspend meanwhile decided the store; this reset has nothing left to do.
      if (this.currentRole !== "degraded" || this.fallback !== fallback) return;
      this.switcher.set(fallback);
      this.applyEngine();
      if (this.engineRunning) void engine.syncOnce();
    });
  }

  // ---- engine, status and change notifications --------------------------------------------------

  private runsEngine(): boolean {
    return this.currentRole === "leader" || this.currentRole === "degraded" || this.covering;
  }

  /** Ends the engine's part in this replica: neither its round nor a write under way goes on. */
  private detachEngine(): void {
    this.switcher.endEngineTurn();
    this.engine?.detach();
  }

  private applyEngine(): void {
    const engine = this.engine;
    if (engine === null) return;
    const shouldRun =
      this.engineWanted && this.runsEngine() && !this.engineResetting && this.handover === null;
    if (shouldRun && !this.engineRunning) {
      this.engineRunning = true;
      engine.start();
    } else if (!shouldRun && this.engineRunning) {
      this.engineRunning = false;
      engine.stop();
    }
    this.notifyEngineListeners();
  }

  private broadcastStatus(): void {
    if (this.endpoint === null || this.engine === null || this.currentRole !== "leader") return;
    const status = this.engine.getStatus();
    const serialized = JSON.stringify(status);
    if (serialized === this.lastBroadcastStatus) return;
    this.lastBroadcastStatus = serialized;
    this.endpoint.broadcastStatus(status);
  }

  /** The leader's worker store changed: tell the followers and this tab's own readers. */
  private onLocalChange(tables: string[]): void {
    this.endpoint?.broadcastStoreChanged(tables);
    this.notifyStoreChanged(tables);
  }

  private notifyStoreChanged(tables: string[]): void {
    this.notifyChanged(tables);
    this.notifyEngineListeners();
  }

  private notifyChanged(tables: string[]): void {
    for (const listener of Array.from(this.changeListeners)) listener(tables);
  }

  private notifyEngineListeners(): void {
    for (const listener of Array.from(this.engineListeners)) listener();
  }

  private setRole(role: CoordinatorRole): void {
    if (this.currentRole === role) return;
    this.currentRole = role;
    for (const listener of Array.from(this.roleListeners)) listener();
  }

  // ---- teardown, page lifecycle, sign-out -------------------------------------------------------

  private teardown(error: Error): void {
    this.releaseElection(error);
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
  }

  /** Drops the remote store, the endpoint and the worker; ignores what the old election still says. */
  private releaseElection(error: Error): void {
    this.endCoverWatch();
    this.generation += 1;
    this.remote?.close(error);
    this.remote = null;
    this.endpoint?.close();
    this.endpoint = null;
    this.workerStore?.fail(error);
    this.workerStore = null;
    // Terminating a worker releases its lock (or drops its queued request) at once.
    this.worker?.terminate();
    this.worker = null;
    this.closing?.();
    this.closing = null;
    this.lastBroadcastStatus = "";
    this.handover = null;
    this.endPatience();
  }

  /** `pagehide`: the leader terminates its worker synchronously; rollback and replay recover it. */
  private suspend(): void {
    if (this.currentRole === "retired" || this.currentRole === "suspended") return;
    this.engineBeforeSuspend = this.engineWanted;
    this.engineWanted = false;
    this.applyEngine();
    this.releaseElection(new WorkerClosedError());
    this.switcher.set(null);
    this.setRole("suspended");
  }

  /** `pageshow` after the back/forward cache: the tab joins the election again. */
  private resume(): void {
    if (this.currentRole !== "suspended") return;
    // The sign-out broadcast does not reach a tab frozen in the back/forward cache.
    if (isProfileRetired(this.storage, this.keys.userHash)) {
      void this.retire();
      return;
    }
    this.engineWanted = this.engineBeforeSuspend;
    this.enterElection();
    // The suspend stopped the engine, which paused the open descriptions: a follower's engine never
    // starts again to resume them.
    this.detachEngine();
    this.applyEngine();
  }

  private listenForSignOut(): void {
    const names = [authChannelNameOf(this.keys.userHash), LEGACY_SIGN_OUT_CHANNEL];
    for (const name of names) {
      const channel = this.createChannel(name);
      channel.onmessage = (event) => {
        if (isSignOutOf(event.data, this.options.profile, this.tabId)) void this.retire();
      };
      this.authChannels.push(channel);
    }
  }

  private closeAuthChannels(): void {
    for (const channel of this.authChannels) channel.close();
    this.authChannels.length = 0;
  }
}

/** Resolves when `work` settles, whichever way, or after `ms`. */
async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([work.catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Moves what a degraded tab queued in memory into the replica it was just granted: the outbox,
 * each item's optimistic row, the rejected list and the offline drafts. Items the replica already
 * holds are skipped, and a draft is kept only when the replica has no newer copy of it.
 */
async function migrateFallback(from: FallbackStore, to: WorkerSqliteLocalStore): Promise<void> {
  for (const item of await from.listOutbox()) {
    await enqueueOnce(to, item, from.optimistic.get(item.operationId));
  }
  const queued = new Set((await to.listRejected()).map((rejected) => rejected.operationId));
  for (const rejected of await from.listRejected()) {
    if (queued.has(rejected.operationId)) continue;
    // A rejected write has no optimistic row to bring: the engine already reverted it.
    const { code, message, rejectedAt, ...item } = rejected as RejectedItem;
    await to.reject(item, code, message, rejectedAt);
  }
  await migrateDrafts(
    await from.listOfflineDrafts(),
    await to.listOfflineDrafts(),
    (draft) => draft.docId,
    (draft) => to.putOfflineDraft(draft),
    (draft) => to.replaceOfflineDraft(draft),
  );
  await migrateDrafts(
    await from.listOfflineNoteDrafts(),
    await to.listOfflineNoteDrafts(),
    (draft) => draft.noteId,
    (draft) => to.putOfflineNoteDraft(draft),
    (draft) => to.replaceOfflineNoteDraft(draft),
  );
}

/**
 * Copies drafts the target has no copy of, or atomically replaces one it has only an older copy
 * of; never clobbers newer work. Replacing in one statement keeps the older durable draft intact
 * if the write fails: `putOfflineDraft` keeps the stored scope and merge base, which belong to the
 * older draft, so moving those columns needs the whole row rewritten together.
 */
async function migrateDrafts<T extends { updatedAt: number }>(
  from: T[],
  to: T[],
  keyOf: (draft: T) => string,
  put: (draft: T) => Promise<void>,
  replace: (draft: T) => Promise<void>,
): Promise<void> {
  const held = new Map(to.map((draft) => [keyOf(draft), draft.updatedAt]));
  for (const draft of from) {
    const key = keyOf(draft);
    const updatedAt = held.get(key);
    if (updatedAt === undefined) await put(draft);
    else if (draft.updatedAt > updatedAt) await replace(draft);
    else continue;
    held.set(key, draft.updatedAt);
  }
}
