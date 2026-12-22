import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "../../memory-local-store";
import { CorruptReplicaError } from "../errors";
import { deserializeError, enqueueOnce, isDuplicateOutboxError, serializeError } from "../protocol";
import { rescueQueue, restoreQueue } from "../rescue";
import { SQLITE_FULL, isSqliteFull } from "../sql-db";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

const item = (operationId: string, createdAt = 1) => ({
  operationId,
  fn: "issues:updateIssue",
  args: { operationId, title: `title of ${operationId}` },
  scopeKey: "team:A",
  createdAt,
  attempts: 2,
});

describe("rescueQueue", () => {
  it("reads the outbox and the rejected list of a database, oldest first", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("b", 2));
    await core.enqueue(item("a", 1));
    await core.enqueue(item("c", 3));
    await core.reject(item("c", 3), "CONFLICT", "stale", 9);

    const rescued = rescueQueue(db);

    expect(rescued.outbox.map((entry) => entry.operationId)).toEqual(["a", "b"]);
    expect(rescued.rejected).toEqual([
      expect.objectContaining({ operationId: "c", code: "CONFLICT", rejectedAt: 9 }),
    ]);
  });

  it("returns what it can read when one table is gone", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    db.exec("DROP TABLE rejected_outbox");

    const rescued = rescueQueue(db);

    expect(rescued.outbox).toHaveLength(1);
    expect(rescued.rejected).toEqual([]);
  });

  it("skips a record whose arguments are not JSON and never throws", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("good"));
    db.exec("INSERT INTO outbox VALUES ('bad', 'issues:updateIssue', '{not json', 'team:A', 5, 0)");

    expect(rescueQueue(db).outbox.map((entry) => entry.operationId)).toEqual(["good"]);
  });

  it("returns nothing from a database that is not a replica", async () => {
    const db = await openMemoryDb();
    expect(rescueQueue(db)).toEqual({ outbox: [], rejected: [] });
  });
});

describe("restoreQueue", () => {
  it("puts the rescued writes into a fresh replica and skips the ones it already holds", async () => {
    const fresh = SqliteReplicaCore.open(await openMemoryDb());
    await fresh.enqueue(item("a"));

    const restored = await restoreQueue(fresh, {
      outbox: [item("a"), item("b", 2)],
      rejected: [{ ...item("r"), code: "CONFLICT", message: "stale", rejectedAt: 5 }],
    });

    expect(restored).toBe(2);
    expect((await fresh.listOutbox()).map((entry) => entry.operationId)).toEqual(["a", "b"]);
    expect((await fresh.listRejected()).map((entry) => entry.operationId)).toEqual(["r"]);
  });
});

describe("enqueueOnce", () => {
  const stores = async () => [new MemoryLocalStore(), SqliteReplicaCore.open(await openMemoryDb())];

  it("treats a concurrent duplicate operationId as done without listing the outbox", async () => {
    for (const store of await stores()) {
      let listed = 0;
      const list = store.listOutbox.bind(store);
      store.listOutbox = async () => {
        listed += 1;
        return list();
      };

      await Promise.all([enqueueOnce(store, item("op-1")), enqueueOnce(store, item("op-1"))]);

      expect(listed).toBe(0);
      expect((await store.listOutbox()).map((entry) => entry.operationId)).toEqual(["op-1"]);
    }
  });

  it("never swallows an unrelated enqueue failure", async () => {
    for (const store of await stores()) {
      await expect(
        enqueueOnce(store, item("op-1"), {
          table: "",
          id: "",
          scopeKey: "team:A",
          rev: 1,
          data: {},
        }),
      ).rejects.toThrow(/needs a table and an id/);
      expect(await store.listOutbox()).toEqual([]);
    }
  });
});

describe("isDuplicateOutboxError", () => {
  it("recognizes only duplicate outbox operationId collisions", async () => {
    const sqlite = SqliteReplicaCore.open(await openMemoryDb());
    await sqlite.enqueue(item("op-1"));
    const sqliteError = await sqlite
      .enqueue(item("op-1"))
      .then(() => new Error("expected the duplicate enqueue to fail"))
      .catch((error: unknown) => error);
    expect(isDuplicateOutboxError(sqliteError)).toBe(true);

    const memory = new MemoryLocalStore();
    await memory.enqueue(item("op-1"));
    const memoryError = await memory
      .enqueue(item("op-1"))
      .then(() => new Error("expected the duplicate enqueue to fail"))
      .catch((error: unknown) => error);
    expect(isDuplicateOutboxError(memoryError)).toBe(true);

    expect(isDuplicateOutboxError(new Error("duplicate-ish"))).toBe(false);
    expect(isDuplicateOutboxError(Object.assign(new Error("full"), { resultCode: 13 }))).toBe(
      false,
    );
    expect(isDuplicateOutboxError(new CorruptReplicaError(new Error("corrupt")))).toBe(false);
    expect(
      isDuplicateOutboxError(
        Object.assign(new Error("UNIQUE constraint failed: issues.id"), { resultCode: 1555 }),
      ),
    ).toBe(false);
  });
});

describe("errors across the worker boundary keep the SQLite result code", () => {
  it("round-trips SQLITE_FULL so the tab can tell a full disk from any other failure", () => {
    const error = Object.assign(new Error("disk full"), { resultCode: SQLITE_FULL | (3 << 8) });
    const serialized = serializeError(error);
    expect(serialized.resultCode).toBe(SQLITE_FULL | (3 << 8));
    expect(isSqliteFull(deserializeError(serialized))).toBe(true);
  });

  it("round-trips the corrupt-replica class by name", () => {
    const back = deserializeError(serializeError(new CorruptReplicaError(new Error("x"))));
    expect(back).toBeInstanceOf(CorruptReplicaError);
  });
});
