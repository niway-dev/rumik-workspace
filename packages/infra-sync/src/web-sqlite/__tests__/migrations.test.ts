import {
  REPLICA_V1_SQL,
  REPLICA_V2_SQL,
  REPLICA_V3_SQL,
  REPLICA_V4_SQL,
  REPLICA_V5_SQL,
  REPLICA_V6_SQL,
} from "@rumik/domain/sync";
import { describe, expect, it } from "vitest";
import { CorruptReplicaError, NewerSchemaError } from "../errors";
import { REPLICA_MIGRATIONS } from "../migrations";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import type { Oo1DatabaseLike } from "../sql-db";
import { loadSqlite, openMemoryDb } from "./memoryDb";

async function exportBytes(db: { pointer?: unknown }) {
  const { capi } = await loadSqlite();
  return capi.sqlite3_js_db_export(db.pointer as number);
}

describe("replica schema", () => {
  it("runs the shared v1 to v6 files, in that order, as steps 1 to 6", () => {
    expect(REPLICA_MIGRATIONS).toEqual([
      REPLICA_V1_SQL,
      REPLICA_V2_SQL,
      REPLICA_V3_SQL,
      REPLICA_V4_SQL,
      REPLICA_V5_SQL,
      REPLICA_V6_SQL,
    ]);
  });

  it("upgrades a v2 file in place: adds offline_doc_drafts and keeps rows and drafts-free state", async () => {
    const db = await openMemoryDb();
    db.exec(REPLICA_V1_SQL);
    db.exec(REPLICA_V2_SQL);
    db.exec("PRAGMA user_version = 2");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd1', 'ws', 1, '{"id":"d1","title":"Kept"}')`,
    );
    const store = SqliteReplicaCore.open(db);
    expect(store.pragmas().userVersion).toBe(6);
    expect((await store.getRow("docs", "d1"))?.data.title).toBe("Kept");
    expect(await store.listOfflineDrafts()).toEqual([]);
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: { type: "doc" },
      draftContent: { type: "doc" },
      updatedAt: 5,
    });
    expect((await store.listOfflineDrafts()).map((d) => d.docId)).toEqual(["d1"]);
    store.close();
  });

  it("upgrades a v3 file in place: adds mirror_manifest, keeps its rows and drafts", async () => {
    const db = await openMemoryDb();
    for (const sql of [REPLICA_V1_SQL, REPLICA_V2_SQL, REPLICA_V3_SQL]) db.exec(sql);
    db.exec("PRAGMA user_version = 3");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd1', 'ws', 1, '{"id":"d1","title":"Kept"}')`,
    );
    const store = SqliteReplicaCore.open(db);
    expect(store.pragmas().userVersion).toBe(6);
    expect((await store.getRow("docs", "d1"))?.data.title).toBe("Kept");
    db.exec(
      `INSERT INTO mirror_manifest VALUES ('d1', 'ws', 'workspace/DOC-1-a.md', 1, 'h', 'f', 1)`,
    );
    await store.purgeScope("ws", 5);
    expect(
      db.exec({ sql: "SELECT count(*) FROM mirror_manifest", returnValue: "resultRows" }).flat(),
    ).toEqual([0]);
    store.close();
  });

  it("upgrades a v4 file in place: adds the note tables, keeps its rows, drafts and manifest", async () => {
    const db = await openMemoryDb();
    for (const sql of [REPLICA_V1_SQL, REPLICA_V2_SQL, REPLICA_V3_SQL, REPLICA_V4_SQL]) {
      db.exec(sql);
    }
    db.exec("PRAGMA user_version = 4");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd1', 'ws', 1, '{"id":"d1","title":"Kept"}')`,
    );
    db.exec(`INSERT INTO offline_doc_drafts VALUES ('d1', 'ws', 1, '{}', '{}', 1)`);
    db.exec(
      `INSERT INTO mirror_manifest VALUES ('d1', 'ws', 'workspace/DOC-1-a.md', 1, 'h', 'f', 1)`,
    );
    const store = SqliteReplicaCore.open(db);
    expect(store.pragmas().userVersion).toBe(6);
    expect((await store.getRow("docs", "d1"))?.data.title).toBe("Kept");
    expect((await store.listOfflineDrafts()).map((d) => d.docId)).toEqual(["d1"]);
    expect(
      db.exec({ sql: "SELECT count(*) FROM mirror_manifest", returnValue: "resultRows" }).flat(),
    ).toEqual([1]);
    expect(await store.listOfflineNoteDrafts()).toEqual([]);
    await store.applyBatch({
      upserts: [
        {
          table: "notes",
          id: "n1",
          scopeKey: "user:m1",
          rev: 1,
          data: { title: "Café standup", excerpt: "Ship the notes" },
        },
      ],
      deletes: [],
    });
    expect((await store.searchNotes("cafe")).map((row) => row.id)).toEqual(["n1"]);
    store.close();
  });

  it("upgrades a v5 file in place: rebuilds note_search with body and backfills cached bodies", async () => {
    const db = await openMemoryDb();
    for (const sql of [
      REPLICA_V1_SQL,
      REPLICA_V2_SQL,
      REPLICA_V3_SQL,
      REPLICA_V4_SQL,
      REPLICA_V5_SQL,
    ]) {
      db.exec(sql);
    }
    db.exec("PRAGMA user_version = 5");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('notes', 'n1', 'user:m1', 1, '{"id":"n1","title":"Upgrade note","excerpt":"short","updatedAt":1}')`,
    );
    const long = `${"filler ".repeat(40)}needle`;
    const content = JSON.stringify({
      rootId: "n1",
      rev: 1,
      headRev: 1,
      schemaVersion: 1,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: long },
              { type: "text", text: "body", marks: [{ type: "bold" }] },
            ],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "line" },
              { type: "hardBreak" },
              { type: "text", text: "two" },
            ],
          },
        ],
      },
    }).replaceAll("'", "''");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('bodies', 'n1', 'user:m1', 1, '${content}')`,
    );
    const store = SqliteReplicaCore.open(db);
    expect(store.pragmas().userVersion).toBe(6);
    expect((await store.searchNotes("upgrade")).map((row) => row.id)).toEqual(["n1"]);
    // Adjacent formatted inline text joins like the runtime extractor; blocks and hard breaks separate.
    expect((await store.searchNotes("needlebody")).map((row) => row.id)).toEqual(["n1"]);
    expect((await store.searchNotes("line two")).map((row) => row.id)).toEqual(["n1"]);
    store.close();
  });

  it("rejects a note draft that is not valid JSON at the table, not only in the store", async () => {
    const db = await openMemoryDb();
    SqliteReplicaCore.open(db);
    expect(() =>
      db.exec(`INSERT INTO offline_note_drafts VALUES ('n', 'user:m1', 1, '{', '{}', 1)`),
    ).toThrow();
  });

  it("rejects a draft that is not valid JSON at the table, not only in the store", async () => {
    const db = await openMemoryDb();
    SqliteReplicaCore.open(db);
    expect(() =>
      db.exec(`INSERT INTO offline_doc_drafts VALUES ('d', 'ws', 1, '{', '{}', 1)`),
    ).toThrow();
  });

  it("upgrades a v1 file in place: adds the doc search tables and keeps its rows", async () => {
    const db = await openMemoryDb();
    db.exec(REPLICA_V1_SQL);
    db.exec("PRAGMA user_version = 1");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('issues', 'i1', 'ws', 1, '{"id":"i1","title":"Kept"}')`,
    );
    // A doc Layer 7.1 already synced: the v2 step must index it.
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd0', 'ws', 1, '{"id":"d0","title":"Café Handbook"}')`,
    );
    const store = SqliteReplicaCore.open(db);
    expect(store.pragmas().userVersion).toBe(6);
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Kept");
    expect((await store.searchDocs("cafe hand")).map((row) => row.id)).toEqual(["d0"]);
    await store.applyBatch({
      upserts: [{ table: "docs", id: "d1", scopeKey: "ws", rev: 1, data: { title: "New doc" } }],
      deletes: [],
    });
    expect((await store.searchDocs("new")).map((row) => row.id)).toEqual(["d1"]);
    store.close();
  });

  it("creates v1 on an empty file and sets user_version", async () => {
    const db = await openMemoryDb();
    const store = SqliteReplicaCore.open(db);
    const tables = db
      .exec({
        sql: "SELECT name FROM sqlite_master WHERE type = 'table'",
        returnValue: "resultRows",
      })
      .flat()
      .map(String);
    for (const name of [
      "rows",
      "sync_cursors",
      "access_state",
      "outbox",
      "rejected_outbox",
      "pending_hydration",
      "child_heads",
      "issue_search",
      "issue_search_ids",
      "doc_search",
      "doc_search_ids",
      "offline_doc_drafts",
      "mirror_manifest",
      "note_search",
      "note_search_ids",
      "offline_note_drafts",
      "local_note_audio",
      "body_lru",
    ]) {
      expect(tables).toContain(name);
    }
    expect(store.pragmas().userVersion).toBe(REPLICA_MIGRATIONS.length);
    store.close();
  });

  it("opens a file the desktop created from the same DDL, and keeps its rows", async () => {
    const db = await openMemoryDb();
    db.exec(REPLICA_V1_SQL);
    db.exec("PRAGMA user_version = 1");
    db.exec(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('teams', 't1', 'ws', 1, '{"id":"t1"}')`,
    );
    const store = SqliteReplicaCore.open(db);
    expect((await store.getRow("teams", "t1"))?.data).toEqual({ id: "t1" });
    store.close();
  });

  it("opens twice without migrating again", async () => {
    const db = await openMemoryDb();
    SqliteReplicaCore.open(db);
    const second = SqliteReplicaCore.open(db);
    expect(second.pragmas().userVersion).toBe(REPLICA_MIGRATIONS.length);
    second.close();
  });

  it("refuses a file from a newer build and leaves its bytes exactly as they were", async () => {
    const db = await openMemoryDb();
    db.exec("CREATE TABLE future (x INTEGER); INSERT INTO future VALUES (1)");
    db.exec(`PRAGMA user_version = ${REPLICA_MIGRATIONS.length + 1}`);
    const before = await exportBytes(db);

    // Export once more right before the refusal closes the handle: those are the bytes `open`
    // leaves behind.
    let after: Uint8Array | undefined;
    const { capi } = await loadSqlite();
    const watched: Oo1DatabaseLike = {
      exec: db.exec.bind(db) as Oo1DatabaseLike["exec"],
      close: () => {
        after = capi.sqlite3_js_db_export(db.pointer as number);
        db.close();
      },
    };

    let thrown: unknown;
    try {
      SqliteReplicaCore.open(watched);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NewerSchemaError);
    expect(thrown).toMatchObject({
      userVersion: REPLICA_MIGRATIONS.length + 1,
      supportedVersion: REPLICA_MIGRATIONS.length,
    });
    // The database was closed by the refusal, so its handle is gone.
    expect(db.isOpen()).toBe(false);

    // The file is byte-for-byte what it was: no table, no pragma, no journal change.
    expect(after).toBeDefined();
    expect(Buffer.from(after as Uint8Array).equals(Buffer.from(before))).toBe(true);

    const { oo1, wasm } = await loadSqlite();
    const copy = new oo1.DB(":memory:", "c");
    const pointer = wasm.allocFromTypedArray(before);
    capi.sqlite3_deserialize(
      copy.pointer as number,
      "main",
      pointer,
      before.length,
      before.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
    );
    expect(copy.selectValue("PRAGMA user_version")).toBe(REPLICA_MIGRATIONS.length + 1);
    expect(copy.selectValue("SELECT count(*) FROM sqlite_master")).toBe(1);
    copy.close();
  });

  it("issues no statement but the version read when it refuses a newer file", () => {
    const statements: string[] = [];
    let closed = false;
    const spy: Oo1DatabaseLike = {
      exec(...args: never[]) {
        const options = args[0] as unknown as { sql: string };
        statements.push(options.sql);
        return options.sql.startsWith("PRAGMA user_version")
          ? [{ user_version: REPLICA_MIGRATIONS.length + 5 }]
          : [];
      },
      close: () => {
        closed = true;
      },
    };
    expect(() => SqliteReplicaCore.open(spy)).toThrow(NewerSchemaError);
    expect(statements).toEqual(["PRAGMA user_version"]);
    expect(closed).toBe(true);
  });

  it("reports corruption found after open on a read, not only at open", async () => {
    const db = await openMemoryDb();
    const store = SqliteReplicaCore.open(db);
    await store.applyBatch({
      upserts: [{ table: "teams", id: "t1", scopeKey: "team:A", rev: 1, data: { id: "t1" } }],
      deletes: [],
    });
    const { oo1, capi, wasm } = await loadSqlite();
    const bytes = capi.sqlite3_js_db_export(db.pointer as number);
    const pageSize = Number(db.selectValue("PRAGMA page_size"));
    const rowsPage = Number(
      db.selectValue("SELECT rootpage FROM sqlite_master WHERE name = 'rows'"),
    );
    store.close();

    // Page 1 (schema, user_version) stays intact; the `rows` b-tree page is overwritten.
    const broken = new Uint8Array(bytes);
    broken.fill(0xff, (rowsPage - 1) * pageSize, rowsPage * pageSize);
    const target = new oo1.DB(":memory:", "c");
    capi.sqlite3_deserialize(
      target.pointer as number,
      "main",
      wasm.allocFromTypedArray(broken),
      broken.length,
      broken.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
    );
    const reopened = SqliteReplicaCore.open(target);
    await expect(reopened.listRows("teams")).rejects.toBeInstanceOf(CorruptReplicaError);
    reopened.close();
  });

  it("reports a file that is not a database as CorruptReplicaError", () => {
    const broken: Oo1DatabaseLike = {
      exec() {
        throw Object.assign(new Error("file is not a database"), { resultCode: 26 });
      },
      close: () => undefined,
    };
    expect(() => SqliteReplicaCore.open(broken)).toThrow(CorruptReplicaError);
  });
});
