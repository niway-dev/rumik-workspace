import { REPLICA_V1_SQL } from "@rumik/domain/sync";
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
  it("runs the one shared v1 file and nothing else as step 1", () => {
    expect(REPLICA_MIGRATIONS).toEqual([REPLICA_V1_SQL]);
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
    expect(second.pragmas().userVersion).toBe(1);
    second.close();
  });

  it("refuses a file from a newer build and leaves its bytes exactly as they were", async () => {
    const db = await openMemoryDb();
    db.exec("CREATE TABLE future (x INTEGER); INSERT INTO future VALUES (1)");
    db.exec(`PRAGMA user_version = ${REPLICA_MIGRATIONS.length + 1}`);
    const before = await exportBytes(db);

    let thrown: unknown;
    try {
      SqliteReplicaCore.open(db);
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

    // Re-open the same bytes and compare: nothing was written, no table, no pragma.
    const { oo1, capi, wasm } = await loadSqlite();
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
      changes: () => 0,
      close: () => {
        closed = true;
      },
    };
    expect(() => SqliteReplicaCore.open(spy)).toThrow(NewerSchemaError);
    expect(statements).toEqual(["PRAGMA user_version"]);
    expect(closed).toBe(true);
  });

  it("reports a file that is not a database as CorruptReplicaError", () => {
    const broken: Oo1DatabaseLike = {
      exec() {
        throw Object.assign(new Error("file is not a database"), { resultCode: 26 });
      },
      changes: () => 0,
      close: () => undefined,
    };
    expect(() => SqliteReplicaCore.open(broken)).toThrow(CorruptReplicaError);
  });
});
