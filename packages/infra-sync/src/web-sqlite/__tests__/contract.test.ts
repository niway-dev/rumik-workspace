import { describe, expect, it } from "vitest";
import { runLocalStoreContract } from "../../testing";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

// AC4: the same suite `MemoryLocalStore` and `IndexedDbLocalStore` pass, against real SQLite WASM.
runLocalStoreContract(async () => SqliteReplicaCore.open(await openMemoryDb()));

describe("SqliteReplicaCore pragmas", () => {
  it("applies the durability pragmas that read back on :memory:", async () => {
    const store = SqliteReplicaCore.open(await openMemoryDb());
    const pragmas = store.pragmas();
    // FULL and INCREMENTAL read back everywhere; `:memory:` keeps its journal in memory, so the
    // TRUNCATE mode only reads back on OPFS (measured in Layer 1).
    expect(pragmas.synchronous).toBe(2);
    expect(pragmas.autoVacuum).toBe(2);
    expect(pragmas.userVersion).toBe(1);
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
