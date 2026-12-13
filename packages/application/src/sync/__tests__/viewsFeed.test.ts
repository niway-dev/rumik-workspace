import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import type { SyncPullResult } from "@rumik/domain/repositories";
import { ENTITY_TABLES, SYNC_SCHEMA_TABLE, syncedTables } from "../entity-tables";
import { emptyPull, localRow, op, setup, warm } from "./helpers";

const sqlite3 = await sqlite3InitModule();

// A view moves from the creator's `user:` scope to a team scope: `exit` in the first feed, `enter`
// in the second. Same shape as the server's `views:moveView`.
const exitOp = op({
  seq: 5,
  kind: "exit",
  scopeKey: "user:M",
  fromScopeKey: "user:M",
  rootKind: "view",
  entityKind: "view",
  rootId: "v1",
  entityId: "v1",
  rootRev: 2,
  patch: {},
});
const enterOp = op({
  seq: 9,
  kind: "enter",
  scopeKey: "team:A",
  fromScopeKey: "user:M",
  rootKind: "view",
  entityKind: "view",
  rootId: "v1",
  entityId: "v1",
  rootRev: 2,
  patch: { id: "v1", scopeKey: "team:A", rev: 2, teamId: "A", name: "Shared" },
});

describe("view rows in the feed", () => {
  it("maps the view and memberPrefs entity kinds to their tables", () => {
    expect(ENTITY_TABLES.view).toBe("views");
    expect(ENTITY_TABLES.memberPrefs).toBe("memberPrefs");
    expect(syncedTables()).toEqual(expect.arrayContaining(["views", "memberPrefs"]));
  });

  it("a reader of only the old scope deletes the row on exit", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "user:M": 4 });
    await store.applyBatch({
      upserts: [localRow("views", "v1", "user:M", 1, { name: "Mine" })],
      deletes: [],
    });
    transport.onPull = (): SyncPullResult => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [{ scopeKey: "user:M", ops: [exitOp], hasMore: false }],
    });
    await engine.syncOnce();
    expect(await store.getRow("views", "v1")).toBeNull();
  });

  it.each(["exit-first", "enter-first"] as const)(
    "a reader of both scopes keeps one row (%s)",
    async (order) => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { "user:M": 4, "team:A": 8 });
      await store.applyBatch({
        upserts: [localRow("views", "v1", "user:M", 1, { name: "Mine" })],
        deletes: [],
      });
      const user = { scopeKey: "user:M", ops: [exitOp], hasMore: false };
      const team = { scopeKey: "team:A", ops: [enterOp], hasMore: false };
      transport.onPull = (): SyncPullResult => ({
        kind: "ok",
        accessVersion: 1,
        scopes: order === "exit-first" ? [user, team] : [team, user],
      });
      await engine.syncOnce();
      const rows = await store.listRows("views");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: "v1", scopeKey: "team:A", rev: 2 });
      expect(rows[0]?.data.name).toBe("Shared");
    },
  );

  it("an upgraded client backfills views and memberPrefs once per warm scope", async () => {
    const { store, transport, engine } = setup();
    // A client of the previous build: cursors, no record of its table set.
    await warm(store, 1, { ws: 5, "team:A": 7, "user:M": 3 });
    transport.onPull = ({ clientAccessVersion }) =>
      clientAccessVersion === 1
        ? emptyPull(1, ["ws", "team:A", "user:M"])
        : { kind: "reconcile", accessVersion: 1, scopes: ["ws", "team:A", "user:M"] };
    transport.onBootstrap = ({ scopeKey }) => ({
      startSeq: 50,
      rows:
        scopeKey === "user:M"
          ? [
              { table: "views", row: { id: "v1", scopeKey, rev: 1, name: "Mine" } },
              { table: "memberPrefs", row: { id: "M", scopeKey, rev: 1, pins: [] } },
            ]
          : [],
      next: null,
    });
    await engine.syncOnce();
    expect(transport.bootstraps.map((call) => call.scopeKey).sort()).toEqual([
      "team:A",
      "user:M",
      "ws",
    ]);
    expect(await store.getRow("views", "v1")).toMatchObject({ scopeKey: "user:M" });
    expect(await store.getRow("memberPrefs", "M")).toMatchObject({ scopeKey: "user:M" });
    // The cursor stays where it was: the operations after it replay over the backfill.
    expect(await store.getCursors()).toMatchObject({ ws: 5, "team:A": 7, "user:M": 3 });
    for (const scopeKey of ["ws", "team:A", "user:M"]) {
      expect((await store.getRow(SYNC_SCHEMA_TABLE, scopeKey))?.data.tables).toEqual(
        syncedTables(),
      );
    }

    // A second round does nothing more.
    const before = transport.bootstraps.length;
    await engine.syncOnce();
    expect(transport.bootstraps).toHaveLength(before);
  });

  it("backfills views and memberPrefs and moves a view through the SQLite WASM replica", async () => {
    const store = SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"));
    const { transport, engine } = setup(1000, { store });
    await warm(store, 1, { ws: 5, "team:A": 8, "user:M": 4 });
    transport.onPull = () => emptyPull(1, ["ws", "team:A", "user:M"]);
    transport.onBootstrap = ({ scopeKey }) => ({
      startSeq: 50,
      rows:
        scopeKey === "user:M"
          ? [
              { table: "views", row: { id: "v1", scopeKey, rev: 1, name: "Mine" } },
              { table: "memberPrefs", row: { id: "M", scopeKey, rev: 1, pins: [] } },
            ]
          : [],
      next: null,
    });
    await engine.syncOnce();
    expect(await store.getRow("views", "v1")).toMatchObject({ scopeKey: "user:M", rev: 1 });
    expect(await store.getRow("memberPrefs", "M")).toMatchObject({ scopeKey: "user:M", rev: 1 });

    // Moving the view leaves one row in the new scope on SQLite.
    transport.onPull = (): SyncPullResult => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        { scopeKey: "user:M", ops: [exitOp], hasMore: false },
        { scopeKey: "team:A", ops: [enterOp], hasMore: false },
      ],
    });
    await engine.syncOnce();
    const rows = await store.listRows("views");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "v1", scopeKey: "team:A", rev: 2 });
  });
});
