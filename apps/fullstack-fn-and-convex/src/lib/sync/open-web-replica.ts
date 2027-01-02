import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore } from "@rumik/domain/repositories";
import { MemoryLocalStore, type LockManagerLike } from "@rumik/infra-sync";
import {
  clearLegacyIdbOutbox,
  hasLegacyIdbOutbox,
  migrateLegacyIdbOutbox,
  userHashOf,
  type BroadcastChannelLike,
  type ChannelFactory,
  type WorkerPortLike,
} from "@rumik/infra-sync/web-sqlite";
import { createSqliteWorker } from "./create-sqlite-worker";
import { wipeWorkspaceReplica, type WipeWorkspaceResult } from "./replica-recovery";
import {
  WebSqliteCoordinator,
  type DegradeReason,
  type PageEventsLike,
} from "./web-sqlite-coordinator";
import {
  clearRetiredMarker,
  isProfileRetired,
  isWipePending,
  openUserFolder,
  retryPendingSignOutWipe,
  wipeReplicasOnSignOut,
  type MarkerStorageLike,
  type OpfsDirectoryLike,
  type SignOutWipeResult,
} from "./web-sqlite-sign-out";
import { clearWorkspaceHints, forgetWorkspace } from "./workspace-hint";

/** Who owns the replica: one member in one workspace of one deployment. */
export type WebProfile = { deploymentUrl: string; userId: string; workspaceId: string };

/**
 * The web's local store plus what the provider does with it besides reading and writing.
 *
 * - `opfs`: the SQLite replica behind the tab election (`WebSqliteCoordinator`). The leader tab
 *   runs the engine; a follower mirrors it. A tab whose replica cannot open or dies mid-session
 *   keeps working online on a memory store inside the coordinator (`role === "degraded"`).
 * - `memory`: no coordinator at all (no Worker, Web Locks or OPFS, or the member signed out of
 *   this browser): the web works online on a plain `MemoryLocalStore`, and a reload loses what
 *   was still queued.
 */
export type WebReplica = {
  mode: "opfs" | "memory";
  store: ILocalStore;
  /** For the engine's `roundStore`; absent when the store never moves to another replica. */
  roundStore?: ILocalStore;
  /** Wraps the engine for the UI; the identity function in memory mode. */
  attachEngine(engine: SyncEngine): SyncEngine;
  /** Persists the body read times the worker keeps in memory (idle, `pagehide`). */
  flushBodyAccess(): Promise<void>;
  /**
   * Server sign-out succeeded: write the retired marker, tell the other tabs, wipe every
   * workspace folder of the member, the legacy IndexedDB outbox and the workspace hints.
   */
  signOut(): Promise<SignOutWipeResult>;
  /** Stops the engine, closes the database and lets go of the lock. */
  close(): Promise<void>;
};

export type WebReplicaOptions = {
  /** A mount that was already replaced (StrictMode's first effect) opens and closes at once. */
  isCancelled?: () => boolean;
  /** Called with how many stranded legacy IndexedDB records moved into this replica. */
  onMigrated?: (count: number) => void;
  /** Called when this tab falls back to memory (private mode, quota, corruption, lost leader). */
  onDegraded?: (reason: DegradeReason, error?: unknown) => void;
  /** Whether this tab can reach the server as the member right now (`WebSqliteCoordinator`). */
  canSync?: () => boolean;
  deps?: Partial<WebReplicaDeps>;
};

/** The browser services the replica uses; tests pass fakes, the app passes the globals. */
export type WebReplicaDeps = {
  /** `null` when this browser has no Dedicated Workers, or when rendering on the server. */
  createWorker: (() => WorkerPortLike) | null;
  createChannel: ChannelFactory;
  storage: MarkerStorageLike | null;
  pageEvents: PageEventsLike | null;
  /** `null` when this browser has no Web Locks. */
  locks: LockManagerLike | null;
  /** `null` when this browser has no OPFS. */
  getOpfsRoot: (() => Promise<OpfsDirectoryLike>) | null;
  /** The legacy IndexedDB outbox's factory and per-tab locks (defaults: the globals). */
  legacy: { indexedDB?: IDBFactory; locks?: LockManagerLike };
  /** Asks the browser not to evict the origin's storage; `null` where the prompt is not silent. */
  persist: (() => Promise<unknown>) | null;
};

const NO_CHANNEL: ChannelFactory = (): BroadcastChannelLike => ({
  postMessage: () => {},
  onmessage: null,
  close: () => {},
});

/** Without Web Locks nothing else can hold a workspace lock, so the wipe just runs. */
const UNCONTENDED_LOCKS: LockManagerLike = {
  request: async (_name, _options, callback) => callback({}),
};

/** The services of this browser. Safe to call without a DOM: every missing piece is `null`. */
export function browserDeps(): WebReplicaDeps {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const hasOpfs = typeof nav?.storage?.getDirectory === "function";
  const hasLocks = nav?.locks !== undefined;
  const silentPersist =
    typeof nav?.storage?.persist === "function" && !nav.userAgent.includes("Firefox");
  return {
    // `import.meta.env.SSR` is a build-time constant: the server build drops the `createSqliteWorker`
    // branch, so no server chunk refers to the worker file.
    createWorker: import.meta.env.SSR || typeof Worker === "undefined" ? null : createSqliteWorker,
    createChannel:
      typeof BroadcastChannel === "undefined"
        ? NO_CHANNEL
        : (name) => new BroadcastChannel(name) as unknown as BroadcastChannelLike,
    storage: safeLocalStorage(),
    pageEvents: typeof window === "undefined" ? null : window,
    locks: hasLocks ? (nav.locks as unknown as LockManagerLike) : null,
    getOpfsRoot: hasOpfs
      ? () => nav.storage.getDirectory() as unknown as Promise<OpfsDirectoryLike>
      : null,
    legacy: {},
    // Firefox shows a permission prompt for `persist()`; the replica is a cache, so it never asks.
    persist: silentPersist ? () => nav.storage.persist() : null,
  };
}

function safeLocalStorage(): MarkerStorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Opens the replica of one member in one workspace. The SQLite replica needs Workers, Web Locks
 * and OPFS; a browser without them, or a member who signed out of this browser (the `retired`
 * marker, lifted by the next sign-in), gets an online memory store instead, so the web always
 * works. A replica that opens but cannot keep its file (private mode, a full quota, a corrupt
 * file) degrades inside the coordinator and never reaches this fallback.
 */
export async function openWebReplica(
  profile: WebProfile,
  options: WebReplicaOptions = {},
): Promise<WebReplica> {
  const deps: WebReplicaDeps = { ...browserDeps(), ...options.deps };
  const { createWorker } = deps;
  // A member whose sign-out wipe left folders behind: finish it before the marker can be lifted.
  await resumePendingWipe(profile, deps, { liftWhenDone: true });
  let coordinator: WebSqliteCoordinator | null = null;
  if (createWorker !== null && deps.locks !== null && deps.getOpfsRoot !== null) {
    try {
      coordinator = await WebSqliteCoordinator.open({
        profile,
        createWorker,
        createChannel: deps.createChannel,
        storage: deps.storage,
        pageEvents: deps.pageEvents,
        isCancelled: options.isCancelled,
        canSync: options.canSync,
        onDegraded: (reason, error) => {
          console.warn(`The local replica is unavailable (${reason}); working online`, error);
          options.onDegraded?.(reason, error);
        },
      });
    } catch (error) {
      // `ReplicaRetiredError` (signed out here) and a worker that cannot start both land here.
      console.warn("The local replica cannot open; working online", error);
    }
  }
  return coordinator === null
    ? memoryReplica(profile, deps)
    : sqliteReplica(profile, coordinator, deps, options);
}

/** The legacy IndexedDB outbox keys and the workspace hints of one member. */
function clearLegacyOf(
  member: { deploymentUrl: string; userId: string },
  deps: WebReplicaDeps,
): () => Promise<void> {
  return async () => {
    await clearLegacyIdbOutbox(
      { deploymentUrl: member.deploymentUrl, userId: member.userId },
      "indexedDB" in deps.legacy ? { indexedDB: deps.legacy.indexedDB } : {},
    );
    clearWorkspaceHints(deps.storage, member.deploymentUrl, member.userId);
  };
}

/** A retry must not hold up a mount or a sign-in for the full 10 s a stuck lock can take. */
const RETRY_LOCK_TIMEOUT_MS = 3_000;

/**
 * Finishes a sign-out wipe that left folders behind (`retryPendingSignOutWipe`). Resolves `true`
 * when no wipe is pending any more, `false` when something still failed: the retired marker must
 * then stay, so the member's stale replica is never reopened. With `liftWhenDone`, a retired
 * member whose wipe just completed also has the marker lifted. Never throws.
 */
async function resumePendingWipe(
  member: { deploymentUrl: string; userId: string },
  deps: WebReplicaDeps,
  { liftWhenDone }: { liftWhenDone: boolean },
): Promise<boolean> {
  // Without a secure context there is no `crypto.subtle` to hash with, and nothing was wiped.
  if (deps.storage === null || globalThis.crypto?.subtle === undefined) return true;
  try {
    const userHash = await userHashOf(member.deploymentUrl, member.userId);
    if (!isWipePending(deps.storage, userHash)) return true;
    if (liftWhenDone && !isProfileRetired(deps.storage, userHash)) return true;
    const result = await retryPendingSignOutWipe({
      ...member,
      locks: deps.locks ?? UNCONTENDED_LOCKS,
      storage: deps.storage,
      getOpfsRoot: deps.getOpfsRoot,
      clearLegacy: clearLegacyOf(member, deps),
      lockTimeoutMs: RETRY_LOCK_TIMEOUT_MS,
    });
    if (result !== null && result.failed.length > 0) {
      console.warn("The sign-out wipe still has folders left; the retired marker stays", result);
      return false;
    }
    if (liftWhenDone) clearRetiredMarker(deps.storage, userHash);
    return true;
  } catch (error) {
    console.warn("The pending sign-out wipe could not be retried", error);
    return false;
  }
}

function signOutOf(
  profile: Pick<WebProfile, "deploymentUrl" | "userId">,
  deps: WebReplicaDeps,
  coordinator: WebSqliteCoordinator | null,
): () => Promise<SignOutWipeResult> {
  const clearLegacy = clearLegacyOf(profile, deps);
  return async () => {
    // A page without a secure context has no `crypto.subtle`, no Web Locks and no OPFS: there is
    // no replica folder or marker to wipe, only what this tab itself keeps.
    if (globalThis.crypto?.subtle === undefined) {
      await clearLegacy().catch(() => undefined);
      return { userHash: "", wiped: [], failed: [] };
    }
    return wipeReplicasOnSignOut({
      deploymentUrl: profile.deploymentUrl,
      userId: profile.userId,
      tabId: coordinator?.id ?? crypto.randomUUID(),
      coordinator,
      locks: deps.locks ?? UNCONTENDED_LOCKS,
      createChannel: deps.createChannel,
      storage: deps.storage,
      getOpfsRoot: deps.getOpfsRoot,
      clearLegacy,
    });
  };
}

function memoryReplica(profile: WebProfile, deps: WebReplicaDeps): WebReplica {
  const store = new MemoryLocalStore();
  return {
    mode: "memory",
    store,
    attachEngine: (engine) => engine,
    flushBodyAccess: async () => {},
    signOut: async () => {
      const result = await signOutOf(profile, deps, null)();
      await store.clear();
      return result;
    },
    close: async () => {},
  };
}

function sqliteReplica(
  profile: WebProfile,
  coordinator: WebSqliteCoordinator,
  deps: WebReplicaDeps,
  options: WebReplicaOptions,
): WebReplica {
  let closed = false;

  // The legacy `rumik-web-outbox` records move into SQLite once this tab leads: only the leader
  // writes the database, and a degraded tab must not delete from IndexedDB what only memory holds.
  // The records are idempotent (`enqueueOnce`), so a second promotion finds nothing left to move.
  let migrating: Promise<void> = Promise.resolve();
  let leadership = 0;
  let lastRole = coordinator.role;
  const leaderOnly = leaderOnlyStore(coordinator, () => leadership);
  const migrate = (): void => {
    migrating = migrating.then(async () => {
      if (closed || coordinator.role !== "leader") return;
      const result = await migrateLegacyIdbOutbox({
        profile,
        store: leaderOnly,
        ...deps.legacy,
      });
      if (result.migrated > 0 && !closed) options.onMigrated?.(result.migrated);
    });
  };
  const unsubscribeRole = coordinator.subscribeRole(() => {
    if (coordinator.role !== lastRole) {
      lastRole = coordinator.role;
      leadership += 1;
    }
    if (coordinator.role === "leader") migrate();
  });
  if (coordinator.role === "leader") migrate();

  // The browser may evict an origin's storage under pressure; asking is silent where it is silent.
  void deps.persist?.().catch(() => undefined);

  const release = (): void => {
    closed = true;
    unsubscribeRole();
  };

  return {
    mode: "opfs",
    store: coordinator.store,
    roundStore: coordinator.roundStore,
    attachEngine: (engine) => coordinator.attachEngine(engine),
    flushBodyAccess: () => coordinator.flushBodyAccess(),
    signOut: async () => {
      release();
      return signOutOf(profile, deps, coordinator)();
    },
    close: async () => {
      release();
      await coordinator.close();
    },
  };
}

/**
 * The coordinator's store for the legacy migration, which must reach the leader's SQLite file and
 * nothing else. The coordinator's own store quietly replays a call on its memory fallback when the
 * database goes away mid-call, and the migration would then delete the IndexedDB record that only
 * memory holds. Here a call that started, or finished, in a different leadership than the one it
 * began in fails instead, so the record stays in IndexedDB for the next leader (the writes are
 * idempotent: `enqueueOnce`).
 */
function leaderOnlyStore(coordinator: WebSqliteCoordinator, epoch: () => number): ILocalStore {
  const assertLeading = (since: number): void => {
    if (coordinator.role !== "leader" || epoch() !== since) {
      throw new Error("The replica is no longer led by this tab");
    }
  };
  return new Proxy(coordinator.store, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof property !== "string" || typeof value !== "function") return value;
      return async (...args: unknown[]): Promise<unknown> => {
        const since = epoch();
        assertLeading(since);
        const result: unknown = await value.apply(target, args);
        assertLeading(since);
        return result;
      };
    },
  });
}

/**
 * The member lost this workspace (`MEMBER_REVOKED`, or it left `listMyWorkspaces`): forget its
 * slug hint and delete its OPFS folder. Safe to call while this tab's replica is still open: the
 * delete waits for the workspace lock, which the replica's worker releases when the provider
 * unmounts. Never throws.
 */
export async function wipeRevokedWorkspace(
  profile: WebProfile,
  overrides: Partial<WebReplicaDeps> = {},
): Promise<WipeWorkspaceResult> {
  const deps: WebReplicaDeps = { ...browserDeps(), ...overrides };
  forgetWorkspace(deps.storage, profile.deploymentUrl, profile.userId, profile.workspaceId);
  return wipeWorkspaceReplica({
    ...profile,
    locks: deps.locks ?? UNCONTENDED_LOCKS,
    getOpfsRoot: deps.getOpfsRoot,
  });
}

/**
 * A fresh sign-in lifts the retired marker so the next mount opens the replica again, unless the
 * sign-out wipe left folders behind: that wipe is retried first, and the marker is lifted only
 * when the retry finds nothing left (otherwise the member stays on the online memory store).
 */
export async function liftRetiredMarker(
  deploymentUrl: string,
  userId: string,
  overrides: Partial<WebReplicaDeps> = {},
): Promise<void> {
  const deps: WebReplicaDeps = { ...browserDeps(), ...overrides };
  const storage = deps.storage;
  // Without a secure context there is no `crypto.subtle` to hash with, and no replica to open.
  if (storage === null || globalThis.crypto?.subtle === undefined) return;
  try {
    const member = { deploymentUrl, userId };
    if (!(await resumePendingWipe(member, deps, { liftWhenDone: false }))) return;
    clearRetiredMarker(storage, await userHashOf(deploymentUrl, userId));
  } catch (error) {
    console.warn("The retired marker could not be lifted", error);
  }
}

// See docs/features/scoped-sync.md (Decisions: sign-out wipes).
export async function wipeMemberReplicas(
  member: { deploymentUrl: string; userId: string },
  overrides: Partial<WebReplicaDeps> = {},
): Promise<SignOutWipeResult> {
  const deps: WebReplicaDeps = { ...browserDeps(), ...overrides };
  const result = await signOutOf(member, deps, null)();
  if (result.failed.length > 0) {
    console.warn("Some replica folders could not be deleted on sign-out", result.failed);
  }
  return result;
}

// See docs/features/scoped-sync.md (Decisions: sign-out wipes).
export async function hasLocalCopy(
  member: { deploymentUrl: string; userId: string },
  overrides: Partial<WebReplicaDeps> = {},
): Promise<boolean> {
  const deps: WebReplicaDeps = { ...browserDeps(), ...overrides };
  try {
    if (deps.getOpfsRoot !== null && globalThis.crypto?.subtle !== undefined) {
      const userHash = await userHashOf(member.deploymentUrl, member.userId);
      const folders = await openUserFolder(deps, userHash);
      const first = await folders?.user.keys()[Symbol.asyncIterator]().next();
      if (first !== undefined && first.done !== true) return true;
    }
    return await hasLegacyIdbOutbox(
      member,
      "indexedDB" in deps.legacy ? { indexedDB: deps.legacy.indexedDB } : {},
    );
  } catch (error) {
    console.warn("The local copy could not be inspected before sign-out", error);
    return true;
  }
}
