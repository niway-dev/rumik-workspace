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
