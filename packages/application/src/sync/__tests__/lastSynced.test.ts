import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { createSyncEngine } from "../engine";
import { SYNC_META_TABLE, ENTITY_TABLES } from "../entity-tables";
import { FakeTransport, MemoryLocalStore, emptyPull, setup, warmCurrent } from "./helpers";

const sqlite3 = await sqlite3InitModule();

// Layer 5a.1 (spec §6): the last successful sync time survives a restart, so the UI can say
// "synced 3 min ago" before the first round of a new session ends.
describe("lastSyncedAt is persisted", () => {
  it("writes a local-only row when a round ends idle", async () => {
    const { store, transport, engine, clock } = setup(100);
    await warmCurrent(store, 1, { ws: 1 });
    transport.onPull = () => emptyPull(1, ["ws"]);
    clock.value = 4242;
    await engine.syncOnce();
    expect(engine.getStatus().lastSyncedAt).toBe(4242);
    expect(await store.getRow(SYNC_META_TABLE, "lastSyncedAt")).toMatchObject({
      scopeKey: "ws",
      data: { at: 4242 },
    });
  });

  it("is not a synced table", () => {
    expect(Object.values(ENTITY_TABLES)).not.toContain(SYNC_META_TABLE);
  });

  it("does not write while a round ends offline or with more pages", async () => {
    const { store, transport, engine } = setup(100);
    await warmCurrent(store, 1, { ws: 1 });
    transport.online = false;
    await engine.syncOnce();
    expect(await store.getRow(SYNC_META_TABLE, "lastSyncedAt")).toBeNull();
  });

  it("a new engine over the same store starts with the stored time, and keeps it until a round ends", async () => {
    const store = new MemoryLocalStore();
    await warmCurrent(store, 1, { ws: 1 });
    await store.applyBatch({
      upserts: [
        {
          table: SYNC_META_TABLE,
          id: "lastSyncedAt",
          scopeKey: "ws",
          rev: 0,
          data: { at: 777 },
        },
      ],
      deletes: [],
    });
    const transport = new FakeTransport();
    transport.online = false;
    const engine = createSyncEngine({ store, transport, now: () => 9000 });
    await engine.load();
    expect(engine.getStatus().lastSyncedAt).toBe(777);
    // An offline round leaves the stored time alone.
    await engine.syncOnce();
    expect(engine.getStatus()).toMatchObject({ state: "offline", lastSyncedAt: 777 });
  });

  it("ignores a stored value that is not a number", async () => {
    const store = new MemoryLocalStore();
    await store.applyBatch({
      upserts: [
        { table: SYNC_META_TABLE, id: "lastSyncedAt", scopeKey: "ws", rev: 0, data: { at: "x" } },
      ],
      deletes: [],
    });
    const engine = createSyncEngine({ store, transport: new FakeTransport(), now: () => 1 });
    await engine.load();
    expect(engine.getStatus().lastSyncedAt).toBeNull();
  });

  it("losing the ws scope drops the stored time with it", async () => {
    const { store } = setup();
    await warmCurrent(store, 1, { ws: 1 });
    await store.applyBatch({
      upserts: [
        { table: SYNC_META_TABLE, id: "lastSyncedAt", scopeKey: "ws", rev: 0, data: { at: 5 } },
      ],
      deletes: [],
    });
    await store.purgeScope("ws", 10);
    expect(await store.getRow(SYNC_META_TABLE, "lastSyncedAt")).toBeNull();
  });

  it("persists and reloads lastSyncedAt through the SQLite WASM replica", async () => {
    const store = SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"));
    const first = setup(100, { store });
    await warmCurrent(store, 1, { ws: 1 });
    first.transport.onPull = () => emptyPull(1, ["ws"]);
    first.clock.value = 8888;
    await first.engine.syncOnce();

    // A new engine over the same SQLite database opens offline and restores the stored time.
    const offline = new FakeTransport();
    offline.online = false;
    const reopened = createSyncEngine({ store, transport: offline, now: () => 9999 });
    await reopened.load();
    expect(reopened.getStatus().lastSyncedAt).toBe(8888);
    await reopened.syncOnce();
    expect(reopened.getStatus()).toMatchObject({ state: "offline", lastSyncedAt: 8888 });

    await store.purgeScope("ws", 10_000);
    expect(await store.getRow(SYNC_META_TABLE, "lastSyncedAt")).toBeNull();
  });
});
