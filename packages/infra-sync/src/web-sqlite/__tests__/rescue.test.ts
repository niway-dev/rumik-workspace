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

const docDraft = (docId: string, text: string, updatedAt = 100) => ({
  docId,
  scopeKey: "team:A",
  baseBodyRev: 3,
  baseContent: { type: "doc", content: [] },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  },
  updatedAt,
});

const noteDraft = (noteId: string, text: string, updatedAt = 100) => ({
  noteId,
  scopeKey: "user:m1",
  baseBodyRev: 0,
  baseContent: { type: "doc", content: [] },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  },
  updatedAt,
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

  it("reads offline doc and note drafts alongside the outbox and rejected list", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    await core.reject(item("r"), "CONFLICT", "stale", 9);
    await core.putOfflineDraft(docDraft("d1", "mine"));
    await core.putOfflineNoteDraft(noteDraft("n1", "notes"));

    const rescued = rescueQueue(db);

    expect(rescued.outbox.map((entry) => entry.operationId)).toEqual(["a"]);
    expect(rescued.rejected.map((entry) => entry.operationId)).toEqual(["r"]);
    expect(rescued.docDrafts).toEqual([docDraft("d1", "mine")]);
    expect(rescued.noteDrafts).toEqual([noteDraft("n1", "notes")]);
  });

  it("keeps outbox, rejected and readable drafts when a draft table is missing or corrupt", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    await core.reject(item("r"), "CONFLICT", "stale", 9);
    await core.putOfflineDraft(docDraft("d1", "mine"));
    await core.putOfflineNoteDraft(noteDraft("n1", "note"));
    await core.putOfflineNoteDraft(noteDraft("n2", "broken"));
    db.exec("PRAGMA ignore_check_constraints = ON");
    db.exec("UPDATE offline_note_drafts SET draft_content = '{not json' WHERE note_id = 'n2'");
    db.exec("PRAGMA ignore_check_constraints = OFF");
    db.exec("DROP TABLE offline_doc_drafts");

    const rescued = rescueQueue(db);

    expect(rescued.outbox.map((entry) => entry.operationId)).toEqual(["a"]);
    expect(rescued.rejected.map((entry) => entry.operationId)).toEqual(["r"]);
    expect(rescued.docDrafts).toEqual([]);
    expect(rescued.noteDrafts).toEqual([noteDraft("n1", "note")]);
  });

  it("returns what it can read when one table is gone", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    db.exec("DROP TABLE rejected_outbox");

    const rescued = rescueQueue(db);

    expect(rescued.outbox).toHaveLength(1);
    expect(rescued.rejected).toEqual([]);
    expect(rescued.docDrafts).toEqual([]);
    expect(rescued.noteDrafts).toEqual([]);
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
    expect(rescueQueue(db)).toEqual({
      outbox: [],
      rejected: [],
      docDrafts: [],
      noteDrafts: [],
    });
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
    expect(await fresh.listOfflineDrafts()).toEqual([]);
    expect(await fresh.listOfflineNoteDrafts()).toEqual([]);
  });

  it("restores doc and note drafts without overwriting drafts the store already holds", async () => {
    const fresh = SqliteReplicaCore.open(await openMemoryDb());
    await fresh.putOfflineDraft(docDraft("d1", "existing", 999));
    await fresh.putOfflineNoteDraft(noteDraft("n1", "existing", 999));

    const restored = await restoreQueue(fresh, {
      outbox: [item("a")],
      rejected: [],
      docDrafts: [docDraft("d1", "rescued", 100), docDraft("d2", "fresh", 100)],
      noteDrafts: [noteDraft("n1", "rescued", 100), noteDraft("n2", "fresh", 100)],
    });

    expect(restored).toBe(3);
    expect(await fresh.getOfflineDraft("d1")).toEqual(docDraft("d1", "existing", 999));
    expect(await fresh.getOfflineDraft("d2")).toEqual(docDraft("d2", "fresh", 100));
    expect(await fresh.getOfflineNoteDraft("n1")).toEqual(noteDraft("n1", "existing", 999));
    expect(await fresh.getOfflineNoteDraft("n2")).toEqual(noteDraft("n2", "fresh", 100));
  });

  it("skips a draft that fails to write and restores the rest", async () => {
    const fresh = SqliteReplicaCore.open(await openMemoryDb());

    const restored = await restoreQueue(fresh, {
      outbox: [],
      rejected: [],
      docDrafts: [docDraft("bad", "x", Number.NaN), docDraft("good", "y")],
      noteDrafts: [],
    });

    expect(restored).toBe(1);
    expect(await fresh.getOfflineDraft("bad")).toBeNull();
    expect(await fresh.getOfflineDraft("good")).toEqual(docDraft("good", "y"));
  });

  it("restores a legacy rescued queue that carries no drafts", async () => {
    const fresh = new MemoryLocalStore();

    const restored = await restoreQueue(fresh, { outbox: [item("a")], rejected: [] });

    expect(restored).toBe(1);
    expect((await fresh.listOutbox()).map((entry) => entry.operationId)).toEqual(["a"]);
    expect(await fresh.listOfflineDrafts()).toEqual([]);
    expect(await fresh.listOfflineNoteDrafts()).toEqual([]);
  });

  it("restores 100 outbox items with at most one listOutbox call", async () => {
    const fresh = SqliteReplicaCore.open(await openMemoryDb());
    const held = item("op-000", 1);
    const outbox = [
      held,
      ...Array.from({ length: 99 }, (_, index) =>
        item(`op-${String(index + 1).padStart(3, "0")}`, index + 2),
      ),
    ];
    await fresh.enqueue(held);
    let listed = 0;
    const list = fresh.listOutbox.bind(fresh);
    fresh.listOutbox = async () => {
      listed += 1;
      return list();
    };

    const restored = await restoreQueue(fresh, { outbox, rejected: [] });

    expect(restored).toBe(99);
    expect(listed).toBeLessThanOrEqual(1);
    expect(await fresh.listOutbox()).toHaveLength(100);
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
    expect(isDuplicateOutboxError(deserializeError(serializeError(sqliteError)))).toBe(true);

    const memory = new MemoryLocalStore();
    await memory.enqueue(item("op-1"));
    const memoryError = await memory
      .enqueue(item("op-1"))
      .then(() => new Error("expected the duplicate enqueue to fail"))
      .catch((error: unknown) => error);
    expect(isDuplicateOutboxError(memoryError)).toBe(true);
    expect(isDuplicateOutboxError(deserializeError(serializeError(memoryError)))).toBe(true);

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

  it("rejects embedded phrases and other tables, also after the error crosses the worker boundary", () => {
    const circular: Record<string, unknown> = {};
    circular["Outbox already holds operation"] = circular;
    let circularError: unknown;
    try {
      JSON.stringify(circular);
    } catch (error) {
      circularError = error;
    }
    expect(circularError).toBeInstanceOf(TypeError);

    const rejectedWithoutCode = new Error("UNIQUE constraint failed: rejected_outbox.operation_id");
    const rejectedWithCode = Object.assign(
      new Error("UNIQUE constraint failed: rejected_outbox.operation_id"),
      { resultCode: 1555 },
    );
    const falsePositives = [circularError, rejectedWithoutCode, rejectedWithCode];
    for (const error of falsePositives) {
      expect(isDuplicateOutboxError(error)).toBe(false);
      expect(isDuplicateOutboxError(deserializeError(serializeError(error)))).toBe(false);
    }

    const realSqliteWithCode = Object.assign(
      new Error("UNIQUE constraint failed: outbox.operation_id"),
      { resultCode: 1555 },
    );
    const realSqliteMessage = new Error("UNIQUE constraint failed: outbox.operation_id");
    const realMemory = new Error("Outbox already holds operation op-1");
    const real = [realSqliteWithCode, realSqliteMessage, realMemory];
    for (const error of real) {
      expect(isDuplicateOutboxError(error)).toBe(true);
      expect(isDuplicateOutboxError(deserializeError(serializeError(error)))).toBe(true);
    }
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

describe("rescueQueue: what it could not read", () => {
  const failingOn = async (pattern: RegExp, message: string) => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    await core.putOfflineDraft(docDraft("d1", "mine"));
    const exec = db.exec as (options: { sql: string }) => unknown;
    return {
      exec: (options: { sql: string }) => {
        if (pattern.test(options.sql)) throw new Error(message);
        return exec.call(db, options);
      },
      close: () => {},
    } as unknown as typeof db;
  };

  it("names the tables that failed to read and keeps the others", async () => {
    const rescued = rescueQueue(await failingOn(/FROM outbox/, "database disk image is malformed"));

    expect(rescued.unreadable).toEqual(["outbox"]);
    expect(rescued.docDrafts).toEqual([docDraft("d1", "mine")]);
  });

  it("names a table with a record that does not parse", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    await core.enqueue(item("a"));
    db.exec("UPDATE outbox SET args = '{'");

    expect(rescueQueue(db).unreadable).toEqual(["outbox"]);
  });

  it("does not count a table an older schema never had", async () => {
    const rescued = rescueQueue(
      await failingOn(/FROM offline_note_drafts/, "no such table: offline_note_drafts"),
    );

    expect(rescued.unreadable).toBeUndefined();
  });
});
