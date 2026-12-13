import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TransportError,
  type BootstrapResult,
  type FeedOp,
  type FetchRootResult,
  type ILocalStore,
  type ISyncTransport,
  type LocalRow,
  type SyncPullResult,
} from "@rumik/domain/repositories";
import { createSyncEngine } from "../engine";
import { SYNC_SCHEMA_TABLE, syncedTables } from "../entity-tables";

export { TransportError, MemoryLocalStore };

/** A feed operation with every field set; override what a case cares about. */
export function op(overrides: Partial<FeedOp> = {}): FeedOp {
  return {
    seq: 1,
    operationId: "op-1",
    kind: "update",
    scopeKey: "team:A",
    rootKind: "issue",
    rootId: "i1",
    entityKind: "issue",
    entityId: "i1",
    patch: {},
    rootRev: 1,
    actor: { kind: "member", id: "m1" },
    createdAt: 1,
    ...overrides,
  };
}

export function localRow(
  table: string,
  id: string,
  scopeKey: string,
  rev: number,
  data: Record<string, unknown> = {},
): LocalRow {
  return { table, id, scopeKey, rev, data: { id, scopeKey, rev, ...data } };
}

export const emptyPull = (accessVersion: number, scopeKeys: string[]): SyncPullResult => ({
  kind: "ok",
  accessVersion,
  scopes: scopeKeys.map((scopeKey) => ({ scopeKey, ops: [], hasMore: false })),
});

/** A scriptable transport. Replace a handler per test; every call is recorded in `log`. */
export class FakeTransport implements ISyncTransport {
  online = true;
  log: string[] = [];
  calls: { fn: string; args: Record<string, unknown> }[] = [];
  pulls: { clientAccessVersion: number; cursors: Record<string, number> }[] = [];
  bootstraps: { scopeKey: string; page?: { tableIndex: number; cursor: string | null } }[] = [];
  watchers = new Set<() => void>();
  unwatched = 0;

  onPull: (args: {
    clientAccessVersion: number;
    cursors: Record<string, number>;
  }) => Promise<SyncPullResult> | SyncPullResult = () => emptyPull(0, []);
  onBootstrap: (args: {
    scopeKey: string;
    page?: { tableIndex: number; cursor: string | null };
  }) => Promise<BootstrapResult> | BootstrapResult = () => ({ startSeq: 0, rows: [], next: null });
  onFetchRoot: (args: {
    rootKind: string;
    rootId: string;
  }) => Promise<FetchRootResult> | FetchRootResult = () => ({ kind: "gone" });
  onCall: (fn: string, args: Record<string, unknown>) => Promise<unknown> | unknown = () => null;
  queries: { fn: string; args: Record<string, unknown> }[] = [];
  onQuery: (fn: string, args: Record<string, unknown>) => Promise<unknown> | unknown = () => {
    throw new Error("not used");
  };

  async pull(args: { clientAccessVersion: number; cursors: Record<string, number> }) {
    this.log.push("pull");
    this.pulls.push(structuredClone(args));
    return await this.onPull(args);
  }
  async bootstrap(args: {
    scopeKey: string;
    page?: { tableIndex: number; cursor: string | null };
  }) {
    this.log.push(`bootstrap:${args.scopeKey}`);
    this.bootstraps.push(structuredClone(args));
    return await this.onBootstrap(args);
  }
  async fetchRoot(args: { rootKind: string; rootId: string }) {
    this.log.push(`fetchRoot:${args.rootId}`);
    return await this.onFetchRoot(args);
  }
  async query(fn: string, args: Record<string, unknown>) {
    this.log.push(`query:${fn}`);
    this.queries.push({ fn, args: structuredClone(args) });
    return await this.onQuery(fn, args);
  }
  async call(fn: string, args: Record<string, unknown>) {
    this.log.push(`call:${String(args.operationId ?? fn)}`);
    this.calls.push({ fn, args: structuredClone(args) });
    return await this.onCall(fn, args);
  }
  isOnline() {
    return this.online;
  }
  watchHeads(onChange: () => void) {
    this.watchers.add(onChange);
    return () => {
      this.watchers.delete(onChange);
      this.unwatched += 1;
    };
  }
  fireHeads() {
    for (const watcher of this.watchers) watcher();
  }
}

export function setup(now = 1000, options: { prefetchBodies?: boolean; store?: ILocalStore } = {}) {
  const { store = new MemoryLocalStore(), ...engineOptions } = options;
  const transport = new FakeTransport();
  const clock = { value: now };
  const engine = createSyncEngine({ store, transport, now: () => clock.value, ...engineOptions });
  return { store, transport, engine, clock };
}

/** Stores an access state and a cursor per scope, as a finished bootstrap leaves them. */
export async function warm(
  store: ILocalStore,
  accessVersion: number,
  scopes: Record<string, number>,
) {
  await store.setAccessState({ accessVersion, scopes: Object.keys(scopes) });
  for (const [scopeKey, seq] of Object.entries(scopes)) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq } });
  }
}

/**
 * Like {@link warm}, and records that each scope holds this build's whole synced table set, as a
 * finished snapshot of this build does: the upgrade guard then has nothing to backfill.
 */
export async function warmCurrent(
  store: MemoryLocalStore,
  accessVersion: number,
  scopes: Record<string, number>,
) {
  await warm(store, accessVersion, scopes);
  for (const scopeKey of Object.keys(scopes)) {
    await store.applyBatch({
      upserts: [
        {
          table: SYNC_SCHEMA_TABLE,
          id: scopeKey,
          scopeKey,
          rev: 0,
          data: { tables: syncedTables() },
        },
      ],
      deletes: [],
    });
  }
}

export const pending = (
  operationId: string,
  scopeKey: string,
  createdAt = 1,
  extra: Record<string, unknown> = {},
) => ({
  operationId,
  fn: "issues:update",
  args: { operationId, title: `typed text ${operationId}`, ...extra },
  scopeKey,
  createdAt,
  attempts: 0,
});
