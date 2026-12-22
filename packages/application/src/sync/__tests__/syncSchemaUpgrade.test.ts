import { MemoryLocalStore } from "@rumik/infra-sync";
import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { afterEach, describe, expect, it } from "vitest";
import {
  ENTITY_TABLES,
  LEGACY_SYNCED_TABLES,
  SYNC_SCHEMA_TABLE,
  syncedTables,
} from "../entity-tables";
import type { ILocalStore } from "@rumik/domain/repositories";
import {
  TransportError,
  emptyPull,
  localRow,
  op,
  setup as baseSetup,
  warm,
  warmCurrent,
  type FakeTransport,
} from "./helpers";

/** What a Layer 5 build adds: an entity kind the feed gains and a local table for it. */
const ADDED_KIND = "savedView";
const ADDED_TABLE = "savedViews";

function addTable() {
  ENTITY_TABLES[ADDED_KIND] = ADDED_TABLE;
}

/** A build whose synced set is still the legacy one: the tables added since are taken out. */
const SINCE_LEGACY = Object.entries(ENTITY_TABLES).filter(
  ([, table]) => !LEGACY_SYNCED_TABLES.includes(table),
);

function legacySet() {
  for (const [kind] of SINCE_LEGACY) delete ENTITY_TABLES[kind];
}

afterEach(() => {
  delete ENTITY_TABLES[ADDED_KIND];
  for (const [kind, table] of SINCE_LEGACY) ENTITY_TABLES[kind] = table;
});

function serve(transport: FakeTransport, scopes: string[]) {
  transport.onPull = ({ clientAccessVersion }) =>
    clientAccessVersion === 1
      ? emptyPull(1, scopes)
      : { kind: "reconcile", accessVersion: 1, scopes };
}

/** The set a client recorded for a scope, as the store holds it. */
async function recorded(store: ReturnType<typeof baseSetup>["store"], scopeKey: string) {
  const row = await store.getRow(SYNC_SCHEMA_TABLE, scopeKey);
  return row === null ? null : row.data.tables;
}

// The guard is a property of the engine over any `ILocalStore`: run it over the web's real SQLite
// store too (`:memory:` on the real WASM build), so a build N -> N+1 backfill is proven on it.
const sqlite3 = await sqlite3InitModule();
const stores: [string, () => ILocalStore][] = [
  ["MemoryLocalStore", () => new MemoryLocalStore()],
  [
    "SqliteReplicaCore on SQLite WASM",
    () => SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c")),
  ],
];

describe.each(stores)("sync schema upgrade guard (%s)", (_name, makeStore) => {
  const setup = () => baseSetup(1000, { store: makeStore() });

  it("records the synced table set of a scope when it is first bootstrapped", async () => {
    const { store, transport, engine } = setup();
    serve(transport, ["ws"]);
    transport.onBootstrap = () => ({ startSeq: 4, rows: [], next: null });
    await engine.syncOnce();
    expect(await recorded(store, "ws")).toEqual(syncedTables());
    expect(await store.getCursors()).toEqual({ ws: 4 });
  });

  it("does not bootstrap a legacy scope (cursor, no record) when the set did not grow", async () => {
    legacySet();
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5 });
    serve(transport, ["ws"]);
    await engine.syncOnce();
    expect(transport.bootstraps).toEqual([]);
    expect(await recorded(store, "ws")).toEqual(syncedTables());
  });

  it("does not bootstrap a scope that already records this build's whole set", async () => {
    const { store, transport, engine } = setup();
    await warmCurrent(store, 1, { ws: 5 });
    serve(transport, ["ws"]);
    await engine.syncOnce();
    expect(transport.bootstraps).toEqual([]);
    expect(await recorded(store, "ws")).toEqual(syncedTables());
  });

  it("backfills a legacy scope (cursor, no record) for the layer 5 tables", async () => {
    // Layer 5 added `views` and `memberPrefs`; every pre-5 client held the legacy set.
    expect(syncedTables()).toEqual(expect.arrayContaining(["views", "memberPrefs"]));
    expect(LEGACY_SYNCED_TABLES).not.toContain("views");
    expect(LEGACY_SYNCED_TABLES).not.toContain("memberPrefs");
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5 });
    serve(transport, ["ws"]);
    await engine.syncOnce();
    expect(transport.bootstraps).toEqual([{ scopeKey: "ws" }]);
    expect(await recorded(store, "ws")).toEqual(syncedTables());
  });

  it("backfills a legacy scope once when the build adds a table", async () => {
    addTable();
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 7 });
    await store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 3, { title: "Old" })],
      deletes: [],
    });
    serve(transport, ["ws", "team:A"]);
    transport.onBootstrap = ({ scopeKey }) => ({
      startSeq: 20,
      rows: [
        { table: ADDED_TABLE, row: { id: `v-${scopeKey}`, scopeKey, rev: 2 } },
        // Rows of tables the scope already holds are left as they are.
        { table: "issues", row: { id: "i1", scopeKey: "team:A", rev: 9, title: "Newer" } },
      ],
      next: null,
    });
    await engine.syncOnce();

    expect(transport.bootstraps.map((b) => b.scopeKey).sort()).toEqual(["team:A", "ws"]);
    expect(await store.getRow(ADDED_TABLE, "v-ws")).toMatchObject({ scopeKey: "ws", rev: 2 });
    expect(await store.getRow(ADDED_TABLE, "v-team:A")).not.toBeNull();
    expect((await store.getRow("issues", "i1"))?.rev).toBe(3);
    // The cursor stays where the pulls left it: ops after it still replay over the snapshot.
    expect(await store.getCursors()).toEqual({ ws: 5, "team:A": 7 });
    expect(await recorded(store, "ws")).toEqual(syncedTables());

    // Once is enough.
    await engine.syncOnce();
    expect(transport.bootstraps).toHaveLength(2);
  });

  it("backfills only the scopes whose record lacks the new table", async () => {
    addTable();
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 7 });
    await store.applyBatch({
      upserts: [
        localRow(SYNC_SCHEMA_TABLE, "ws", "ws", 0, { tables: syncedTables() }),
        localRow(SYNC_SCHEMA_TABLE, "team:A", "team:A", 0, { tables: LEGACY_SYNCED_TABLES }),
      ],
      deletes: [],
    });
    serve(transport, ["ws", "team:A"]);
    await engine.syncOnce();
    expect(transport.bootstraps.map((b) => b.scopeKey)).toEqual(["team:A"]);
  });

  it("still applies the operations pulled for a scope it backfills", async () => {
    addTable();
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 7 });
    transport.onPull = ({ clientAccessVersion }) =>
      clientAccessVersion === 1
        ? {
            kind: "ok",
            accessVersion: 1,
            scopes: [
              {
                scopeKey: "team:A",
                hasMore: false,
                ops: [
                  op({
                    seq: 8,
                    kind: "create",
                    entityKind: ADDED_KIND,
                    entityId: "v1",
                    rootKind: ADDED_KIND,
                    rootId: "v1",
                    rootRev: 1,
                    patch: { id: "v1", name: "Mine" },
                  }),
                ],
              },
            ],
          }
        : { kind: "reconcile", accessVersion: 1, scopes: ["team:A"] };
    await engine.syncOnce();
    expect(await store.getRow(ADDED_TABLE, "v1")).not.toBeNull();
    expect((await store.getCursors())["team:A"]).toBe(8);
  });

  it("retries a backfill that was interrupted, and records the set only when it finished", async () => {
    addTable();
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5 });
    serve(transport, ["ws"]);
    let failing = true;
    transport.onBootstrap = ({ page }) => {
      if (page === undefined) {
        return {
          startSeq: 9,
          rows: [{ table: ADDED_TABLE, row: { id: "v1", scopeKey: "ws", rev: 1 } }],
          next: { tableIndex: 0, cursor: "c1" },
        };
      }
      if (failing) throw new TransportError("OFFLINE", "lost connection");
      return { startSeq: 9, rows: [], next: null };
    };
    await engine.syncOnce();
    expect(engine.getStatus().state).toBe("offline");
    expect(await recorded(store, "ws")).toBeNull();

    failing = false;
    await engine.syncOnce();
    expect(engine.getStatus().state).toBe("idle");
    expect(await recorded(store, "ws")).toEqual(syncedTables());
    expect(transport.bootstraps.filter((b) => b.page === undefined)).toHaveLength(2);
  });

  it("re-bootstraps after a downgrade and an upgrade, because the older build skipped operations", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5 });
    // A newer build recorded a larger set; this (older) build runs now.
    await store.applyBatch({
      upserts: [
        localRow(SYNC_SCHEMA_TABLE, "ws", "ws", 0, { tables: [...syncedTables(), ADDED_TABLE] }),
      ],
      deletes: [],
    });
    serve(transport, ["ws"]);
    await engine.syncOnce();
    expect(transport.bootstraps).toEqual([]);
    // The record follows the build that is running...
    expect(await recorded(store, "ws")).toEqual(syncedTables());

    // ...so the next upgrade backfills.
    addTable();
    await engine.syncOnce();
    expect(transport.bootstraps.map((b) => b.scopeKey)).toEqual(["ws"]);
  });

  it("drops the record with its scope, so a scope that returns is bootstrapped from scratch", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 7 });
    await store.applyBatch({
      upserts: [localRow(SYNC_SCHEMA_TABLE, "team:A", "team:A", 0, { tables: syncedTables() })],
      deletes: [],
    });
    await store.purgeScope("team:A", 1);
    expect(await recorded(store, "team:A")).toBeNull();
    // Leaving the scope drops it from the warm access state too; the scope returns later.
    expect((await store.getAccessState())?.scopes).toEqual(["ws"]);
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "team:A"] });
    serve(transport, ["ws", "team:A"]);
    transport.onBootstrap = () => ({ startSeq: 11, rows: [], next: null });
    await engine.syncOnce();
    expect((await store.getCursors())["team:A"]).toBe(11);
    expect(await recorded(store, "team:A")).toEqual(syncedTables());
  });

  it("keeps only rows of tables it syncs when it bootstraps a new scope", async () => {
    const { store, transport, engine } = setup();
    serve(transport, ["ws"]);
    transport.onBootstrap = () => ({
      startSeq: 4,
      rows: [
        { table: "teams", row: { id: "t1", scopeKey: "ws", rev: 1 } },
        // A server ahead of this build: a table the client would record as not held.
        { table: ADDED_TABLE, row: { id: "v1", scopeKey: "ws", rev: 1 } },
      ],
      next: null,
    });
    await engine.syncOnce();
    expect(await store.getRow("teams", "t1")).not.toBeNull();
    expect(await store.getRow(ADDED_TABLE, "v1")).toBeNull();
  });

  it("deletes the rows of a dropped table in every scope when the set shrinks, so a later upgrade cannot keep ghosts", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 7 });
    await store.applyBatch({
      upserts: [
        localRow(SYNC_SCHEMA_TABLE, "ws", "ws", 0, { tables: [...syncedTables(), ADDED_TABLE] }),
        localRow(ADDED_TABLE, "v1", "ws", 1),
        localRow(SYNC_SCHEMA_TABLE, "team:A", "team:A", 0, {
          tables: [...syncedTables(), ADDED_TABLE],
        }),
        localRow(ADDED_TABLE, "v2", "team:A", 1),
      ],
      deletes: [],
    });
    serve(transport, ["ws", "team:A"]);
    await engine.syncOnce();
    expect(await store.getRow(ADDED_TABLE, "v1")).toBeNull();
    expect(await store.getRow(ADDED_TABLE, "v2")).toBeNull();
  });

  it("repairs a record that is not a list of table names", async () => {
    legacySet();
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5 });
    await store.applyBatch({
      upserts: [localRow(SYNC_SCHEMA_TABLE, "ws", "ws", 0, { tables: [1, 2] })],
      deletes: [],
    });
    serve(transport, ["ws"]);
    await engine.syncOnce();
    expect(transport.bootstraps).toEqual([]);
    expect(await recorded(store, "ws")).toEqual(syncedTables());
  });
});
