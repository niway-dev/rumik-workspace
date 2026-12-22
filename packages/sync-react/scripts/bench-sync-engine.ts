/**
 * Baseline of the client sync engine (docs/plans/code-audit.md, module 1).
 *
 *   BENCH_DIR=<an existing folder on a real disk> bun packages/sync-react/scripts/bench-sync-engine.ts
 *
 * Runs the real engine over the real SQLite schema (`replica-v*.sql`) in files under BENCH_DIR, with
 * a scripted transport and no network. The store calls it counts are exact. The times are this
 * machine only: they include no Tauri IPC, no `postMessage` and no OPFS, so an app is slower. The
 * script leaves its database files (a few MB each) in BENCH_DIR.
 */
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { createSyncEngine } from "@rumik/application/sync";
import type { FeedOp, ILocalStore, ISyncTransport, LocalRow } from "@rumik/domain/repositories";
import { SqliteReplicaCore, ChangeCoalescer, tablesChangedBy } from "@rumik/infra-sync/web-sqlite";
import { SYNC_SCHEMA_TABLE, syncedTables } from "../../application/src/sync/entity-tables";
import { ReplicaReader, rowsKey } from "../src/replica-reader";

const benchDir = process.env.BENCH_DIR;
if (benchDir === undefined) throw new Error("Set BENCH_DIR to an existing folder on a real disk");

const SCOPE = "team:A";
const ISSUES = Number(process.env.BENCH_ISSUES ?? 5000);
/** `PAGE_SIZE` of `convex/sync.ts`. */
const PAGE = 200;
const WRITES = new Set([
  "applyBatch",
  "applyBatchChecked",
  "removeOutbox",
  "enqueue",
  "setAccessState",
  "purgeScope",
]);

type Pragmas = "desktop" | "web";

/** The slice of the sqlite-wasm `oo1.DB` API the store uses, over `bun:sqlite`. */
function openFile(path: string) {
  const db = new Database(path, { create: true });
  const exec = (options: { sql: string; bind?: readonly unknown[] }): unknown => {
    if (options.bind === undefined) return db.exec(options.sql);
    return db.query(options.sql).all(...(options.bind as never[]));
  };
  return { db, facade: { exec, close: () => db.close() } };
}

/** Counts every call the engine and the reader make on the store. */
function counting(store: ILocalStore) {
  const counts = new Map<string, number>();
  const proxy = new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        counts.set(String(key), (counts.get(String(key)) ?? 0) + 1);
        return value.apply(target, args) as unknown;
      };
    },
  });
  return { store: proxy, counts };
}

/**
 * Emulates the table reports of a desktop or web-leader store (`TauriLocalStore.subscribeTables`):
 * each successful write reports the tables `tablesChangedBy` names, coalesced like the apps do.
 */
function reporting(store: ILocalStore) {
  const listeners = new Set<(tables: readonly string[]) => void>();
  const coalescer = new ChangeCoalescer((tables) => {
    // oxlint-disable-next-line unicorn/no-useless-spread -- the copy guards against unsubscribing while it runs
    for (const listener of [...listeners]) listener(tables);
  });
  const proxy = new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args) as unknown;
        if (result instanceof Promise) {
          return result.then((resolved: unknown) => {
            coalescer.add(tablesChangedBy(String(key), args, resolved));
            return resolved;
          });
        }
        coalescer.add(tablesChangedBy(String(key), args, result));
        return result;
      };
    },
  });
  return {
    store: proxy as ILocalStore,
    subscribeTables: (listener: (tables: readonly string[]) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => coalescer.dispose(),
  };
}

function issue(n: number): LocalRow {
  const id = `issue-${n}`;
  const at = 1_700_000_000_000 + n;
  return {
    table: "issues",
    id,
    scopeKey: SCOPE,
    rev: 1,
    data: {
      id,
      scopeKey: SCOPE,
      rev: 1,
      number: n,
      title: `Issue number ${n} about the quarterly planning work`,
      statusId: `status-${n % 7}`,
      priority: n % 5,
      labelIds: [`label-${n % 9}`, `label-${n % 4}`],
      assigneeMemberId: `member-${n % 12}`,
      createdBy: { kind: "member", id: `member-${n % 12}` },
      position: `a${n}`,
      createdAt: at,
      updatedAt: at,
    },
  };
}

const updates = (count: number): FeedOp[] =>
  Array.from({ length: count }, (_, index) => {
    const seq = index + 1;
    return {
      seq,
      operationId: `op-${seq}`,
      kind: "update",
      scopeKey: SCOPE,
      rootKind: "issue",
      rootId: `issue-${seq}`,
      entityKind: "issue",
      entityId: `issue-${seq}`,
      patch: { priority: 1 },
      rootRev: 2,
      actor: { kind: "member", id: "member-1" },
      createdAt: 1_800_000_000_000 + seq,
    };
  });

/** A server that holds `log` in one scope and pages it as the real one does. */
function server(log: FeedOp[]) {
  const seen = { pulls: 0 };
  const transport: ISyncTransport = {
    pull: async ({ cursors }) => {
      seen.pulls += 1;
      const rest = log.filter((op) => op.seq > (cursors[SCOPE] ?? 0));
      const scope = { scopeKey: SCOPE, ops: rest.slice(0, PAGE), hasMore: rest.length > PAGE };
      return { kind: "ok", accessVersion: 1, scopes: [scope] };
    },
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async () => null,
    isOnline: () => true,
    watchHeads: () => () => undefined,
  };
  return { transport, seen };
}

/** A warm replica of `ISSUES` issues; with `bodies`, every body is stored and current. */
async function world(
  pragmas: Pragmas,
  log: FeedOp[],
  options: { prefetchBodies?: boolean; bodies?: boolean; reportTables?: boolean } = {},
) {
  const { db, facade } = openFile(join(mkdtempSync(join(benchDir!, "sync-")), "replica.db"));
  const core = SqliteReplicaCore.open(facade as never, { maxBodies: 1e9, maxBodyBytes: 1e12 });
  // The desktop core opens in WAL and never sets `synchronous`, so it stays at SQLite's FULL.
  if (pragmas === "desktop") db.exec("PRAGMA journal_mode = WAL");
  const numbers = Array.from({ length: ISSUES }, (_, index) => index + 1);
  const withBodies = options.bodies === true ? numbers : [];
  await core.setAccessState({ accessVersion: 1, scopes: [SCOPE] });
  await core.applyBatch({
    upserts: [
      ...numbers.map(issue),
      {
        table: SYNC_SCHEMA_TABLE,
        id: SCOPE,
        scopeKey: SCOPE,
        rev: 0,
        data: { tables: syncedTables() },
      },
      ...withBodies.map((n) => ({
        table: "bodies",
        id: `issue-${n}`,
        scopeKey: SCOPE,
        rev: 1,
        data: { headRev: 1, content: {} },
      })),
    ],
    deletes: [],
    cursor: { scopeKey: SCOPE, seq: 0 },
    childHeads: withBodies.map((n) => ({
      rootId: `issue-${n}`,
      child: "body" as const,
      headRev: 1,
      scopeKey: SCOPE,
    })),
  });
  const { store: counted, counts } = counting(core);
  const report = options.reportTables === true ? reporting(counted) : null;
  const store = report?.store ?? counted;
  const { transport, seen } = server(log);
  const engine = createSyncEngine({
    store,
    transport,
    now: () => 1,
    prefetchBodies: options.prefetchBodies ?? false,
  });
  return {
    core,
    store,
    counts,
    engine,
    seen,
    subscribeTables: report?.subscribeTables,
    dispose: report?.dispose,
  };
}

type World = Awaited<ReturnType<typeof world>>;
const results: Record<string, string | number>[] = [];

async function measure(scenario: string, pragmas: Pragmas, w: World, run: () => Promise<void>) {
  w.counts.clear();
  const start = performance.now();
  await run();
  const ms = performance.now() - start;
  let calls = 0;
  let writes = 0;
  for (const [method, count] of w.counts) {
    calls += count;
    if (WRITES.has(method)) writes += count;
  }
  results.push({
    scenario,
    pragmas,
    ms: Math.round(ms),
    calls,
    writes,
    getRow: w.counts.get("getRow") ?? 0,
    listRows: w.counts.get("listRows") ?? 0,
    listOutbox: w.counts.get("listOutbox") ?? 0,
    pulls: w.seen.pulls,
  });
}

for (const pragmas of ["desktop", "web"] as const) {
  const behind = await world(pragmas, updates(500));
  await measure("A catch up 500 ops", pragmas, behind, () => behind.engine.syncOnce());
  behind.core.close();

  const queued = await world(pragmas, []);
  for (let n = 1; n <= 100; n += 1) {
    await queued.engine.write({
      fn: "issues:updateIssue",
      args: { issueId: `issue-${n}` },
      scopeKey: SCOPE,
    });
  }
  await measure("B push 100 queued writes", pragmas, queued, () => queued.engine.syncOnce());
  queued.core.close();
}

// Nothing to pull and every body already stored: what the desktop's prefetch scan costs.
for (const prefetchBodies of [true, false]) {
  const idle = await world("desktop", [], { prefetchBodies, bodies: true });
  const name = `C idle round, prefetch ${prefetchBodies ? "on" : "off"}`;
  await measure(name, "desktop", idle, () => idle.engine.syncOnce());
  idle.core.close();
}

// One screen holds the issue list. The store reports changed tables as the desktop's does now
// (`readerEngineOf(engine, store)`), so the reader only re-reads the keys a table event names.
const open = await world("desktop", [], { reportTables: true });
const readerEngine =
  open.subscribeTables === undefined
    ? open.engine
    : { ...open.engine, subscribeTables: open.subscribeTables };
const reader = new ReplicaReader(open.store, readerEngine);
const release = reader.acquire(rowsKey("issues"), () => open.store.listRows("issues"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
await settle();
// The 300 ms settle is inside the time of this row; read its `listRows`, not its `ms`.
await measure("D idle round, issue list held", "desktop", open, async () => {
  await open.engine.syncOnce();
  await settle();
});
release();
open.dispose?.();
open.core.close();

// Further behind than one `syncOnce` pulls (5 passes of 200).
const far = await world("desktop", updates(1500));
await measure("E catch up 1500 ops", "desktop", far, () => far.engine.syncOnce());
const cursor = (await far.core.getCursors())[SCOPE];
console.table(results);
console.log(`E ends in state "${far.engine.getStatus().state}" at operation ${cursor} of 1500`);
far.core.close();
