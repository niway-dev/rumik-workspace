import { describe, expect, it } from "vitest";
import { runLocalStoreContract } from "../../testing";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

// AC4: the same suite `MemoryLocalStore` passes, against real SQLite WASM.
runLocalStoreContract(async () => SqliteReplicaCore.open(await openMemoryDb()));

describe("SqliteReplicaCore pragmas", () => {
  it("applies the durability pragmas that read back on :memory:", async () => {
    const store = SqliteReplicaCore.open(await openMemoryDb());
    const pragmas = store.pragmas();
    // FULL and INCREMENTAL read back everywhere; `:memory:` keeps its journal in memory, so the
    // TRUNCATE mode only reads back on OPFS (measured in Layer 1).
    expect(pragmas.synchronous).toBe(2);
    expect(pragmas.autoVacuum).toBe(2);
    expect(pragmas.userVersion).toBe(6);
    store.close();
  });
});

describe("SqliteReplicaCore input validation", () => {
  it("rejects a rejectedAt that is not a whole number of 0 or more, as the desktop does", async () => {
    const store = SqliteReplicaCore.open(await openMemoryDb());
    const item = {
      operationId: "op1",
      fn: "issues.create",
      args: {},
      scopeKey: "team:A",
      createdAt: 1,
      attempts: 0,
    };
    await expect(store.purgeScope("team:A", Number.NaN)).rejects.toThrow(/rejectedAt/);
    await expect(store.reject(item, "E", "m", -1.5)).rejects.toThrow(/rejectedAt/);
    expect(await store.listRejected()).toEqual([]);
    store.close();
  });
});

describe("SqliteReplicaCore query plans", () => {
  it("listRows uses rows_scope when scoped and orders nothing with a temp B-tree", async () => {
    const raw = await openMemoryDb();
    const statements: string[] = [];
    const recording = {
      exec: (...args: unknown[]) => {
        statements.push((args[0] as { sql: string }).sql);
        return (raw.exec as unknown as (...a: unknown[]) => unknown)(args[0]);
      },
      close: () => raw.close(),
    };
    const store = SqliteReplicaCore.open(recording);
    statements.length = 0;
    await store.listRows("issues", { scopeKey: "team:A" });
    await store.listRows("issues");
    const rowQueries = statements.filter((sql) => sql.includes("FROM rows WHERE tbl ="));
    expect(rowQueries).toHaveLength(2);
    const scopedQuery = rowQueries.find((sql) => sql.includes("scope_key = ?"));
    const unscopedQuery = rowQueries.find((sql) => !sql.includes("scope_key = ?"));
    expect(scopedQuery).toBeDefined();
    expect(unscopedQuery).toBeDefined();
    const plan = (sql: string): string[] =>
      (
        raw.exec({
          sql: `EXPLAIN QUERY PLAN ${sql}`,
          rowMode: "object",
          returnValue: "resultRows",
        }) as unknown as { detail: string }[]
      ).map((row) => row.detail);
    const scoped = plan(scopedQuery ?? "");
    expect(scoped.some((detail) => detail.includes("rows_scope"))).toBe(true);
    expect(scoped.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
    const unscoped = plan(unscopedQuery ?? "");
    expect(unscoped.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
    store.close();
  });
});
