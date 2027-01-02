// A browser in miniature for the coordinator tests: several tabs, each with a real
// `createSyncEngine`, sharing Web Locks, a BroadcastChannel network, `localStorage`, and one
// "OPFS file" per pool directory (a real `SqliteReplicaCore` over `:memory:`). Workers run the real
// `runSqliteWorker` in-process; `terminate()` releases their lock, as a browser does.
import { createSyncEngine, TransportError, type SyncEngine } from "@rumik/application/sync";
import type {
  BootstrapResult,
  FeedOp,
  ISyncTransport,
  SyncPullResult,
} from "@rumik/domain/repositories";
import { SqliteReplicaCore, type WorkerPortLike } from "@rumik/infra-sync/web-sqlite";
import { FakeBroadcastNetwork, FakeLockManager } from "@rumik/infra-sync/testing";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { vi } from "vitest";
import type { WebReplicaDeps } from "../open-web-replica";
import { runSqliteWorker, type OpenedReplica } from "../sqlite-worker-host";
import {
  WebSqliteCoordinator,
  type DegradeReason,
  type PageEventsLike,
  type WebSqliteCoordinatorOptions,
} from "../web-sqlite-coordinator";
import type { MarkerStorageLike } from "../web-sqlite-sign-out";

export const PROFILE = {
  deploymentUrl: "https://rumik-test.convex.cloud",
  userId: "user-1",
  workspaceId: "workspace-1",
};

let sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>> | undefined;

/** Loads the WASM for real, once, so fake-timer tests never wait on real I/O. */
export async function warmSqlite(): Promise<void> {
  sqlite3 ??= await sqlite3InitModule();
}

async function openCore(): Promise<SqliteReplicaCore> {
  await warmSqlite();
  if (sqlite3 === undefined) throw new Error("sqlite3 is not loaded");
  return SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"));
}

// Captured when this module loads, before any test installs fake timers, so they stay real.
const realSetTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);

/**
 * Advances the fake clock in `stepMs` steps until `isDone()`, waiting one real millisecond after
 * each step. Some work under test is really asynchronous (`crypto.subtle` hashes, fake-indexeddb's
 * `setImmediate`) and must schedule its fake timer before the clock passes it. A fixed number of
 * steps with only microtask yields ran out in a few milliseconds on a starved CI runner, before
 * that work had scheduled anything, and the awaited promise never settled. The fake clock now
 * runs about `stepMs` times faster than real time, and the loop is bounded by real time instead.
 */
export async function advanceUntil(
  isDone: () => boolean,
  { stepMs = 25, realLimitMs = 10_000 }: { stepMs?: number; realLimitMs?: number } = {},
): Promise<void> {
  const deadline = realNow() + realLimitMs;
  while (!isDone()) {
    if (realNow() > deadline) throw new Error(`still pending after ${realLimitMs} ms of real time`);
    await vi.advanceTimersByTimeAsync(stepMs);
    await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
  }
}

/** Lets queued microtasks, and the messages they post, run. */
export async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await vi.advanceTimersByTimeAsync(0);
}

export function memoryStorage(): MarkerStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

export class FakePage implements PageEventsLike {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: "pagehide" | "pageshow", event: object = {}): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) listener(event);
  }
}

/** A transport that is offline, and counts how many `watchHeads` subscriptions are live. */
export class StubTransport implements ISyncTransport {
  watchCalls = 0;
  active = 0;
  private offline = () => Promise.reject(new TransportError("OFFLINE", "offline"));
  pull = this.offline;
  bootstrap = this.offline;
  fetchRoot = this.offline;
  query = this.offline;
  call = this.offline;
  isOnline = () => false;
  watchHeads(): () => void {
    this.watchCalls += 1;
    this.active += 1;
    let live = true;
    return () => {
      if (live) this.active -= 1;
      live = false;
    };
  }
}

/**
 * An online server holding one scope (`team:A`) of issues. `bootstrap` snapshots `rows` at `seq`,
 * `pull` returns the `ops` after the client's cursor, and `call` records the pushed writes.
 */
export class ServerTransport implements ISyncTransport {
  watchCalls = 0;
  active = 0;
  online = true;
  accessVersion = 1;
  scopeKey = "team:A";
  seq = 10;
  rows: Record<string, unknown>[] = [];
  ops: FeedOp[] = [];
  bootstraps: string[] = [];
  pushed: string[] = [];
  pull = async ({
    clientAccessVersion,
    cursors,
  }: {
    clientAccessVersion: number;
    cursors: Record<string, number>;
  }): Promise<SyncPullResult> =>
    clientAccessVersion !== this.accessVersion
      ? { kind: "reconcile", accessVersion: this.accessVersion, scopes: [this.scopeKey] }
      : {
          kind: "ok",
          accessVersion: this.accessVersion,
          scopes: [
            {
              scopeKey: this.scopeKey,
              ops: this.ops.filter((op) => op.seq > (cursors[this.scopeKey] ?? 0)),
              hasMore: false,
            },
          ],
        };
  bootstrap = async ({ scopeKey }: { scopeKey: string }): Promise<BootstrapResult> => {
    this.bootstraps.push(scopeKey);
    return {
      startSeq: this.seq,
      rows: this.rows.map((row) => ({ table: "issues", row: structuredClone(row) })),
      next: null,
    };
  };
  fetchRoot = () => Promise.resolve({ kind: "gone" as const });
  query = (): Promise<unknown> => Promise.reject(new TransportError("OFFLINE", "not served"));
  call = async (_fn: string, args: Record<string, unknown>): Promise<unknown> => {
    this.pushed.push(String(args.operationId));
    return null;
  };
  isOnline = () => this.online;
  private readonly watchers = new Set<() => void>();
  watchHeads(onChange: () => void): () => void {
    this.watchers.add(onChange);
    this.watchCalls += 1;
    this.active += 1;
    return () => {
      if (this.watchers.delete(onChange)) this.active -= 1;
    };
  }
  fireHeads(): void {
    for (const watcher of this.watchers) watcher();
  }

  /** The server moves ahead: one issue changes and the feed gets the matching update. */
  update(id: string, title: string): void {
    this.seq += 1;
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) throw new Error(`No issue ${id}`);
    row.title = title;
    row.rev = Number(row.rev) + 1;
    this.ops.push({
      seq: this.seq,
      operationId: `server-${this.seq}`,
      kind: "update",
      scopeKey: this.scopeKey,
      rootKind: "issue",
      rootId: id,
      entityKind: "issue",
      entityId: id,
      patch: { title },
      rootRev: Number(row.rev),
      actor: { kind: "member", id: "m1" },
      createdAt: 1,
    });
  }
}

export type StoreHooks = {
  /** Runs before the real call reaches the "file". */
  before?: (method: string, args: unknown[]) => Promise<void>;
  /** Runs after the call committed, before its answer is sent. */
  after?: (method: string, args: unknown[]) => Promise<void>;
};

export type Tab = {
  name: string;
  coordinator: WebSqliteCoordinator;
  engine: SyncEngine;
  transport: StubTransport | ServerTransport;
  page: FakePage;
  degraded: { reason: DegradeReason; error?: unknown }[];
  /** The owners of the workers this tab spawned, oldest first. */
  workers: string[];
};

export class World {
  readonly locks = new FakeLockManager();
  readonly network = new FakeBroadcastNetwork();
  readonly storage = memoryStorage();
  /** One "OPFS file" per pool directory. */
  readonly disks = new Map<string, SqliteReplicaCore>();
  /** How many times a worker opened a replica (loaded the WASM and opened OPFS). */
  opens = 0;
  openError: Error | null = null;
  unrecovered = false;
  /** While set, a worker's open waits on it: the leader is "loading". */
  openGate: Promise<void> | null = null;
  private readonly hooks = new Map<string, StoreHooks>();
  private readonly tabs = new Map<string, Tab>();
  private readonly ports = new Map<string, WorkerPortLike>();
  private workerSeq = 0;

  hook(tab: string, hooks: StoreHooks): void {
    this.hooks.set(tab, hooks);
  }

  disk(): SqliteReplicaCore {
    const [first] = [...this.disks.values()];
    if (first === undefined) throw new Error("No replica was opened");
    return first;
  }

  async tab(
    name: string,
    overrides: Partial<WebSqliteCoordinatorOptions> & {
      profile?: typeof PROFILE;
      transport?: StubTransport | ServerTransport;
    } = {},
  ): Promise<Tab> {
    const { transport: givenTransport, ...coordinatorOverrides } = overrides;
    const degraded: Tab["degraded"] = [];
    const workers: string[] = [];
    const page = new FakePage();
    const coordinator = await WebSqliteCoordinator.open({
      profile: PROFILE,
      createChannel: this.network.factoryFor(name),
      storage: this.storage,
      pageEvents: page,
      tabId: name,
      onDegraded: (reason, error) => degraded.push({ reason, error }),
      createWorker: () => {
        const owner = `${name}/w${++this.workerSeq}`;
        workers.push(owner);
        return this.spawnWorker(name, owner);
      },
      ...coordinatorOverrides,
    });
    const transport = givenTransport ?? new StubTransport();
    const engine = coordinator.attachEngine(
      createSyncEngine({
        store: coordinator.store,
        roundStore: coordinator.roundStore,
        transport,
        now: Date.now,
      }),
    );
    engine.start();
    const tab: Tab = { name, coordinator, engine, transport, page, degraded, workers };
    this.tabs.set(name, tab);
    await settle();
    return tab;
  }

  /**
   * The browser services of one tab for `openWebReplica`: its worker, channels, locks and page,
   * over this world's shared storage and "OPFS" (an empty directory tree: only the wipes read it).
   */
  replicaDeps(name: string, overrides: Partial<WebReplicaDeps> = {}): WebReplicaDeps {
    return {
      createWorker: () => this.spawnWorker(name, `${name}/w${++this.workerSeq}`),
      createChannel: this.network.factoryFor(name),
      storage: this.storage,
      pageEvents: new FakePage(),
      locks: this.locks.forOwner(`${name}/main`),
      getOpfsRoot: async () => {
        throw Object.assign(new Error("not found"), { name: "NotFoundError" });
      },
      legacy: { indexedDB: undefined, locks: undefined },
      persist: null,
      ...overrides,
    };
  }

  /** The tab's main thread dies: its channels go silent, its worker's lock is released. */
  crash(name: string): void {
    this.network.dropOwner(name);
    for (const [owner, port] of this.ports) {
      if (owner.startsWith(`${name}/`)) port.terminate();
    }
  }

  /** The tab's newest worker throws outside any call (`worker.onerror`). */
  failWorker(name: string): void {
    const owners = [...this.ports.keys()].filter((owner) => owner.startsWith(`${name}/`));
    const latest = owners[owners.length - 1];
    if (latest === undefined) throw new Error(`Tab ${name} has no worker`);
    this.ports.get(latest)?.onerror?.(new Error("worker crashed"));
  }

  /** The tab's main thread freezes (Chrome's background freeze): silent, but its worker keeps the lock. */
  freeze(name: string): void {
    this.network.dropOwner(name);
  }

  private spawnWorker(tab: string, owner: string): WorkerPortLike {
    let dead = false;
    const scope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (message: unknown) => {
        const copy = structuredClone(message);
        queueMicrotask(() => {
          if (!dead) port.onmessage?.({ data: copy });
        });
      },
    };
    const port: WorkerPortLike = {
      onmessage: null,
      onerror: null,
      postMessage: (message) => {
        const copy = structuredClone(message);
        queueMicrotask(() => {
          if (!dead) scope.onmessage?.({ data: copy });
        });
      },
      terminate: () => {
        dead = true;
        this.locks.releaseOwner(owner);
      },
    };
    this.ports.set(owner, port);
    runSqliteWorker(scope, {
      locks: this.locks.forOwner(owner),
      openReplica: async ({ poolDirectory }) => this.openReplica(tab, poolDirectory),
    });
    return port;
  }

  private async openReplica(tab: string, poolDirectory: string): Promise<OpenedReplica> {
    this.opens += 1;
    if (this.openGate !== null) await this.openGate;
    if (this.openError !== null) throw this.openError;
    let disk = this.disks.get(poolDirectory);
    if (disk === undefined) {
      disk = await openCore();
      this.disks.set(poolDirectory, disk);
    }
    const file = disk;
    const hooks = this.hooks;
    const store = new Proxy(file, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver) as unknown;
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          const hook = hooks.get(tab);
          await hook?.before?.(String(property), args);
          const result = await (value as (...rest: unknown[]) => Promise<unknown>).apply(
            target,
            args,
          );
          await hook?.after?.(String(property), args);
          return result;
        };
      },
    });
    return {
      store,
      unrecovered: this.unrecovered,
      rescueQueue: () => file.rescueQueue(),
      flushBodyAccess: () => file.flushBodyAccess(),
      replaceOfflineDraft: (draft) => store.replaceOfflineDraft(draft),
      replaceOfflineNoteDraft: (draft) => store.replaceOfflineNoteDraft(draft),
      // The file stays: it is what the next leader opens.
      shutdown: async () => {},
    };
  }
}
