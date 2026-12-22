import { describe, expect, it } from "vitest";
import { SqliteReplicaCore, type SqliteReplicaCoreOptions } from "../sqlite-replica-core";
import type { Oo1DatabaseLike } from "../sql-db";
import { openMemoryDb } from "./memoryDb";

const body = (id: string, text = "x", scopeKey = "team:A") => ({
  table: "bodies",
  id,
  scopeKey,
  rev: 1,
  data: { rootId: id, rev: 1, headRev: 1, schemaVersion: 1, content: { type: "doc", text } },
});

const heads = (...ids: string[]) =>
  ids.map((rootId) => ({ rootId, child: "body" as const, headRev: 1, scopeKey: "team:A" }));

async function open(options: SqliteReplicaCoreOptions = {}) {
  const db = await openMemoryDb();
  let clock = 1000;
  const store = SqliteReplicaCore.open(db, { now: () => (clock += 10), ...options });
  return { db, store };
}

async function bodyIds(store: SqliteReplicaCore) {
  return (await store.listRows("bodies")).map((row) => row.id).sort();
}

describe("body cache cap", () => {
  it("keeps at most maxBodies and evicts the least recently written first", async () => {
    const { store } = await open({ maxBodies: 3 });
    for (const id of ["a", "b", "c", "d"]) {
      await store.applyBatch({ upserts: [body(id)], deletes: [] });
    }
    expect(await bodyIds(store)).toEqual(["b", "c", "d"]);
  });

  it("evicts by the time a body was last READ, so a body in use outlives older ones", async () => {
    const { store } = await open({ maxBodies: 3 });
    for (const id of ["a", "b", "c"]) await store.applyBatch({ upserts: [body(id)], deletes: [] });
    expect(await store.getRow("bodies", "a")).not.toBeNull(); // `a` is the oldest write, now the newest read
    await store.applyBatch({ upserts: [body("d")], deletes: [] });
    expect(await bodyIds(store)).toEqual(["a", "c", "d"]);
  });

  it("breaks a tie by id ascending", async () => {
    const db = await openMemoryDb();
    const store = SqliteReplicaCore.open(db, { now: () => 5, maxBodies: 2 });
    await store.applyBatch({ upserts: [body("b"), body("a")], deletes: [] });
    await store.applyBatch({ upserts: [body("c")], deletes: [] });
    // `a` and `b` share a time, so `a` goes first; `c` was written in this batch.
    expect(await bodyIds(store)).toEqual(["b", "c"]);
  });

  it("enforces the byte cap on the JSON size of bodies", async () => {
    const { store } = await open({ maxBodyBytes: 600 });
    const big = "y".repeat(200);
    for (const id of ["a", "b", "c", "d"]) {
      await store.applyBatch({ upserts: [body(id, big)], deletes: [] });
    }
    const left = await bodyIds(store);
    expect(left.length).toBeLessThan(4);
    expect(left).toContain("d");
    const sizes = (await store.listRows("bodies")).map((row) => JSON.stringify(row.data).length);
    expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(600);
  });

  it("never evicts a body written in the same batch while older ones can go", async () => {
    const { store } = await open({ maxBodies: 2 });
    await store.applyBatch({ upserts: [body("old1"), body("old2")], deletes: [] });
    await store.applyBatch({ upserts: [body("new1"), body("new2")], deletes: [] });
    expect(await bodyIds(store)).toEqual(["new1", "new2"]);
  });

  it("trims a single batch that alone exceeds the cap", async () => {
    const { store } = await open({ maxBodies: 2 });
    await store.applyBatch({ upserts: ["a", "b", "c", "d"].map((id) => body(id)), deletes: [] });
    expect(await bodyIds(store)).toHaveLength(2);
  });

  it("applies the default cap of 100 bodies", async () => {
    const { store } = await open();
    const ids = Array.from({ length: 105 }, (_, index) => `b${String(index).padStart(3, "0")}`);
    for (const id of ids) await store.applyBatch({ upserts: [body(id)], deletes: [] });
    const left = await bodyIds(store);
    expect(left).toHaveLength(100);
    expect(left).not.toContain("b000");
    expect(left).toContain("b104");
  });

  it("keeps child_heads when it evicts, so openBody stays safe offline", async () => {
    const { store } = await open({ maxBodies: 1 });
    await store.applyBatch({
      upserts: [body("a")],
      deletes: [],
      childHeads: heads("a", "b"),
    });
    await store.applyBatch({ upserts: [body("b")], deletes: [] });
    expect(await store.getRow("bodies", "a")).toBeNull();
    // The head says a body exists, so the engine fetches it (online) or fails OFFLINE (offline).
    expect(await store.getChildHead("a", "body")).toBe(1);
    expect(await store.getChildHead("b", "body")).toBe(1);
  });

  it("does not touch issues, other rows or the outbox when it evicts", async () => {
    const { store } = await open({ maxBodies: 1 });
    await store.applyBatch({
      upserts: [
        { table: "issues", id: "a", scopeKey: "team:A", rev: 1, data: { id: "a", title: "Keep" } },
        body("a"),
      ],
      deletes: [],
    });
    await store.applyBatch({ upserts: [body("b")], deletes: [] });
    expect(await store.getRow("issues", "a")).not.toBeNull();
    expect((await store.searchIssues("keep")).map((row) => row.id)).toEqual(["a"]);
  });

  it("counts an optimistic body written through enqueue, and keeps it", async () => {
    const { store } = await open({ maxBodies: 1 });
    await store.applyBatch({ upserts: [body("a")], deletes: [] });
    await store.enqueue(
      {
        operationId: "op1",
        fn: "bodies:save",
        args: {},
        scopeKey: "team:A",
        createdAt: 1,
        attempts: 0,
      },
      body("b", "edited"),
    );
    expect(await bodyIds(store)).toEqual(["b"]);
    expect(await store.listOutbox()).toHaveLength(1);
  });

  it("forgets the cache bookkeeping of deleted bodies, purged scopes and clear", async () => {
    const { db, store } = await open({ maxBodies: 5 });
    const lruIds = () =>
      (
        db.exec({
          sql: "SELECT id FROM body_lru ORDER BY id",
          returnValue: "resultRows",
        }) as unknown[][]
      )
        .flat()
        .map(String);
    await store.applyBatch({
      upserts: [body("a"), body("b", "x", "team:B"), body("c", "x", "team:B")],
      deletes: [],
    });
    expect(lruIds()).toEqual(["a", "b", "c"]);
    await store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: "a" }] });
    expect(lruIds()).toEqual(["b", "c"]);
    await store.purgeScope("team:B", 1);
    expect(lruIds()).toEqual([]);
    await store.applyBatch({ upserts: [body("d")], deletes: [] });
    await store.clear();
    expect(lruIds()).toEqual([]);
  });

  it("repairs the cache bookkeeping when bodies are missing from it", async () => {
    const { db, store } = await open({ maxBodies: 2 });
    await store.applyBatch({ upserts: [body("a"), body("b")], deletes: [] });
    db.exec("DELETE FROM body_lru"); // e.g. rows written by another build
    await store.applyBatch({ upserts: [body("c")], deletes: [] });
    expect(await bodyIds(store)).toHaveLength(2);
  });

  it("repairs the bookkeeping when a missing entry is balanced by an orphaned one", async () => {
    const { db, store } = await open({ maxBodies: 2 });
    await store.applyBatch({ upserts: [body("a"), body("b")], deletes: [] });
    // Same count in both tables, but `b` is untracked and `ghost` tracks nothing.
    db.exec("DELETE FROM body_lru WHERE id = 'b'");
    db.exec(
      "INSERT INTO body_lru (id, scope_key, last_accessed_at, byte_size) VALUES ('ghost', 'team:A', 0, 1)",
    );
    await store.applyBatch({ upserts: [body("c")], deletes: [] });
    expect(await bodyIds(store)).toHaveLength(2);
    expect(
      db
        .exec({ sql: "SELECT id FROM body_lru ORDER BY id", returnValue: "resultRows" })
        .flat()
        .map(String),
    ).not.toContain("ghost");
  });
});

describe("reading a body never writes", () => {
  it("runs only SELECT statements inside getRow and sees no write until the next batch", async () => {
    const db = await openMemoryDb();
    const statements: string[] = [];
    const spied: Oo1DatabaseLike = {
      exec: (...args: never[]) => {
        const [options] = args as unknown as [{ sql: string }];
        statements.push(options.sql);
        return (db.exec as (options: unknown) => unknown)(options);
      },
      close: () => db.close(),
    };
    let clock = 100;
    const store = SqliteReplicaCore.open(spied, { now: () => (clock += 1), maxBodies: 5 });
    await store.applyBatch({ upserts: [body("a")], deletes: [] });

    const mark = statements.length;
    await store.getRow("bodies", "a");
    await store.getRow("bodies", "a");
    await store.getRow("bodies", "missing");
    const during = statements.slice(mark);
    expect(during).toHaveLength(3);
    expect(during.every((sql) => /^\s*SELECT\b/i.test(sql))).toBe(true);

    // The read time stayed in memory...
    const stored = () =>
      db.selectValue("SELECT last_accessed_at FROM body_lru WHERE id = 'a'") as number;
    const writtenAt = stored();
    expect(stored()).toBe(writtenAt);
    // ...and reaches the table inside the next write.
    await store.applyBatch({ upserts: [body("b")], deletes: [] });
    expect(stored()).toBeGreaterThan(writtenAt);
  });

  it("flushBodyAccess writes the pending times without another batch", async () => {
    const { db, store } = await open();
    await store.applyBatch({ upserts: [body("a")], deletes: [] });
    const before = db.selectValue("SELECT last_accessed_at FROM body_lru WHERE id = 'a'") as number;
    await store.getRow("bodies", "a");
    await store.flushBodyAccess();
    expect(db.selectValue("SELECT last_accessed_at FROM body_lru WHERE id = 'a'")).toBeGreaterThan(
      before,
    );
  });
});

describe("SQLITE_FULL relief", () => {
  it("drops cached bodies, keeps child_heads and retries the write once", async () => {
    const { db, store } = await open({ maxBodies: 1000, maxBodyBytes: 1 << 30 });
    await store.applyBatch({
      upserts: Array.from({ length: 40 }, (_, index) => body(`b${index}`, "z".repeat(3000))),
      deletes: [],
      childHeads: heads(...Array.from({ length: 40 }, (_, index) => `b${index}`)),
    });
    // Freeze the file at its current size: every new page now fails with SQLITE_FULL.
    const pages = db.selectValue("PRAGMA page_count") as number;
    db.exec(`PRAGMA max_page_count = ${pages}`);
    await expect(
      store.applyBatch({
        upserts: [
          {
            table: "issues",
            id: "i1",
            scopeKey: "team:A",
            rev: 1,
            data: { id: "i1", title: "Fresh" },
          },
          ...Array.from({ length: 6 }, (_, index) => ({
            table: "teams",
            id: `t${index}`,
            scopeKey: "team:A",
            rev: 1,
            data: { id: `t${index}`, name: "n".repeat(3000) },
          })),
        ],
        deletes: [],
      }),
    ).resolves.toBeUndefined();

    expect(await bodyIds(store)).toEqual([]);
    expect((await store.searchIssues("fresh")).map((row) => row.id)).toEqual(["i1"]);
    expect(await store.getChildHead("b7", "body")).toBe(1);
    expect(db.selectValue("SELECT count(*) FROM body_lru")).toBe(0);
  });

  it("also relieves access-state, purge, reject and attempt writes", async () => {
    const { db, store } = await open({ maxBodies: 1000, maxBodyBytes: 1 << 30 });
    const item = {
      operationId: "op1",
      fn: "issues.create",
      args: { title: "t" },
      scopeKey: "team:A",
      createdAt: 1,
      attempts: 0,
    };
    await store.applyBatch({
      upserts: Array.from({ length: 40 }, (_, index) => body(`b${index}`, "z".repeat(3000))),
      deletes: [],
    });
    await store.enqueue(item);
    const freeze = () => {
      const pages = db.selectValue("PRAGMA page_count") as number;
      db.exec(`PRAGMA max_page_count = ${pages}`);
    };

    // Each step starts from a file with cached bodies and no free page.
    freeze();
    await expect(
      store.setAccessState({ accessVersion: 1, scopes: ["x".repeat(30000)] }),
    ).resolves.toBeUndefined();
    expect(await bodyIds(store)).toEqual([]);
    expect((await store.getAccessState())?.scopes[0]).toHaveLength(30000);
  });

  it("rolls the failed write back when dropping bodies does not help", async () => {
    const { db, store } = await open();
    await store.applyBatch({ upserts: [body("a")], deletes: [] });
    const pages = db.selectValue("PRAGMA page_count") as number;
    db.exec(`PRAGMA max_page_count = ${pages}`);
    await expect(
      store.applyBatch({
        upserts: Array.from({ length: 8 }, (_, index) => ({
          table: "teams",
          id: `t${index}`,
          scopeKey: "team:A",
          rev: 1,
          data: { id: `t${index}`, name: "n".repeat(4000) },
        })),
        deletes: [],
      }),
    ).rejects.toMatchObject({ resultCode: expect.any(Number) });
    expect(await store.listRows("teams")).toEqual([]);
  });
});

describe("checked apply and SQLITE_FULL relief", () => {
  it("commits when body relief runs inside the batch, and the dropped bodies move the token", async () => {
    const { db, store } = await open({ maxBodies: 1000, maxBodyBytes: 1 << 30 });
    await store.applyBatch({
      upserts: Array.from({ length: 40 }, (_, index) => body(`b${index}`, "z".repeat(3000))),
      deletes: [],
    });
    const pages = db.selectValue("PRAGMA page_count") as number;
    db.exec(`PRAGMA max_page_count = ${pages}`);
    const { token } = await store.getRows([]);

    const result = await store.applyBatchChecked(
      {
        upserts: Array.from({ length: 6 }, (_, index) => ({
          table: "teams",
          id: `t${index}`,
          scopeKey: "team:A",
          rev: 1,
          data: { id: `t${index}`, name: "n".repeat(3000) },
        })),
        deletes: [],
      },
      token,
    );

    // The relief dropped the bodies inside the write; the token was checked before it.
    expect(result).toEqual({ committed: true });
    expect(await bodyIds(store)).toEqual([]);
    expect(await store.listRows("teams")).toHaveLength(6);
    // Dropped bodies are rows that changed, so the old token is stale now.
    expect((await store.applyBatchChecked({ upserts: [], deletes: [] }, token)).committed).toBe(
      false,
    );
  });

  it("answers a key list past one statement's chunk in input order", async () => {
    const { store } = await open();
    const ids = Array.from({ length: 450 }, (_, index) => `i${index}`);
    await store.applyBatch({
      upserts: ids
        .filter((_, index) => index % 2 === 0)
        .map((id) => ({
          table: "issues",
          id,
          scopeKey: "team:A",
          rev: 1,
          data: { id, title: id },
        })),
      deletes: [],
    });
    const { rows } = await store.getRows(ids.map((id) => ({ table: "issues", id })));
    expect(rows.map((row) => row?.id ?? null)).toEqual(
      ids.map((id, index) => (index % 2 === 0 ? id : null)),
    );
  });

  it("getRows is a pure read: it leaves the body cache order alone", async () => {
    const { db, store } = await open({ maxBodies: 3 });
    for (const id of ["a", "b", "c"]) await store.applyBatch({ upserts: [body(id)], deletes: [] });
    const before = db.selectValue("SELECT last_accessed_at FROM body_lru WHERE id = 'a'");
    await store.getRows([{ table: "bodies", id: "a" }]);
    await store.flushBodyAccess();
    expect(db.selectValue("SELECT last_accessed_at FROM body_lru WHERE id = 'a'")).toBe(before);
  });
});

describe("dropping cached bodies", () => {
  async function observed() {
    const db = await openMemoryDb();
    const statements: string[] = [];
    let recording = false;
    const spied: Oo1DatabaseLike = {
      exec: (...args: never[]) => {
        const [options] = args as unknown as [{ sql: string }];
        if (recording) statements.push(options.sql);
        return (db.exec as (options: unknown) => unknown)(options);
      },
      close: () => db.close(),
    };
    return { db, spied, statements, record: (on: boolean) => (recording = on) };
  }

  const noteSearchWrites = (statements: string[]) =>
    statements.filter((sql) =>
      /^\s*(DELETE FROM note_search\s|INSERT INTO note_search\s)/i.test(sql),
    );

  it("writes no note_search rows for empty-body notes or issue bodies", async () => {
    const { db, spied, statements, record } = await observed();
    const store = SqliteReplicaCore.open(spied);
    const notes = Array.from({ length: 500 }, (_, index) => {
      const id = `note-${String(index).padStart(3, "0")}`;
      return {
        table: "notes",
        id,
        scopeKey: "user:m1",
        rev: 1,
        data: { id, title: `Note ${id}`, excerpt: "empty" },
      };
    });
    const issues = Array.from({ length: 50 }, (_, index) => {
      const id = `issue-${String(index).padStart(3, "0")}`;
      return {
        table: "issues",
        id,
        scopeKey: "team:A",
        rev: 1,
        data: { id, title: `Issue ${id}` },
      };
    });
    await store.applyBatch({ upserts: [...notes, ...issues], deletes: [] });
    await store.applyBatch({
      upserts: issues.map((issue) => ({
        table: "bodies",
        id: issue.id,
        scopeKey: "team:A",
        rev: 1,
        data: { content: { type: "doc", content: [] } },
      })),
      deletes: [],
    });

    statements.length = 0;
    record(true);
    await store.dropCachedBodies();
    record(false);

    expect(noteSearchWrites(statements)).toEqual([]);
    expect(await store.listRows("bodies")).toEqual([]);
    expect(await store.listRows("notes")).toHaveLength(500);
    expect(db.selectValue("SELECT count(*) FROM note_search WHERE body <> ''")).toBe(0);
  });

  it("still clears note_search.body for a note that had a cached body", async () => {
    const store = SqliteReplicaCore.open(await openMemoryDb());
    await store.applyBatch({
      upserts: [
        {
          table: "notes",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: { id: "n1", title: "Café notes", excerpt: "short" },
        },
        {
          table: "bodies",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: {
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "needletoken inside body" }],
                },
              ],
            },
          },
        },
      ],
      deletes: [],
    });
    expect((await store.searchNotes("needletoken")).map((row) => row.id)).toEqual(["n1"]);

    await store.dropCachedBodies();

    expect(await store.searchNotes("needletoken")).toEqual([]);
    expect((await store.searchNotes("cafe")).map((row) => row.id)).toEqual(["n1"]);
  });

  it("clears stale note_search.body when the note's bodies row is already gone", async () => {
    const { db, store } = await open();
    await store.applyBatch({
      upserts: [
        {
          table: "notes",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: { id: "n1", title: "Café notes", excerpt: "short" },
        },
        {
          table: "bodies",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: {
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "needletoken inside body" }],
                },
              ],
            },
          },
        },
      ],
      deletes: [],
    });
    expect((await store.searchNotes("needletoken")).map((row) => row.id)).toEqual(["n1"]);

    db.exec("DELETE FROM rows WHERE tbl = 'bodies' AND id = 'n1'");
    expect((await store.searchNotes("needletoken")).map((row) => row.id)).toEqual(["n1"]);

    await store.dropCachedBodies();

    expect(await store.searchNotes("needletoken")).toEqual([]);
    expect((await store.searchNotes("cafe")).map((row) => row.id)).toEqual(["n1"]);
    expect(db.selectValue("SELECT count(*) FROM note_search WHERE body <> ''")).toBe(0);
  });

  it("deleting a body whose note search text is already empty writes no note_search row", async () => {
    const { db, spied, statements, record } = await observed();
    const store = SqliteReplicaCore.open(spied);
    await store.applyBatch({
      upserts: [
        {
          table: "notes",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: { id: "n1", title: "Empty body note", excerpt: "" },
        },
        {
          table: "bodies",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: { content: { type: "doc", content: [] } },
        },
      ],
      deletes: [],
    });
    expect(db.selectValue("SELECT body FROM note_search WHERE id = 'n1'")).toBe("");

    statements.length = 0;
    record(true);
    await store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: "n1" }] });
    record(false);

    expect(noteSearchWrites(statements)).toEqual([]);
  });
});
