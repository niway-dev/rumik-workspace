import type { FeedOp, ILocalStore, OutboxItem, SyncPullResult } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { localRow, op, setup, warm } from "./helpers";

const sqlite3 = await sqlite3InitModule();

const stores: [string, () => ILocalStore][] = [
  ["memory store", () => new MemoryLocalStore()],
  ["SQLite store", () => SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"))],
];

/** Counts the calls made on a store, and runs a hook right after a read of an `issues` row. */
function watched(inner: ILocalStore) {
  const calls = new Map<string, number>();
  let hook: (() => Promise<void>) | null = null;
  let reads = 0;
  const store = new Proxy(inner, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        calls.set(String(key), (calls.get(String(key)) ?? 0) + 1);
        const result = (await value.apply(target, args)) as unknown;
        const readsIssues =
          (key === "getRow" && args[0] === "issues") ||
          (key === "getRows" &&
            (args[0] as { table: string }[]).some(({ table }) => table === "issues"));
        if (readsIssues) {
          reads += 1;
          const run = hook;
          if (run !== null) await run();
        }
        return result;
      };
    },
  });
  return {
    store,
    calls,
    count: (method: string) => calls.get(method) ?? 0,
    /** `fn(n)` runs after the n-th read (1-based) of an `issues` row, while it answers. */
    onRead(fn: ((n: number) => Promise<void>) | null) {
      hook = fn === null ? null : () => fn(reads);
    },
  };
}

const feed =
  (ops: FeedOp[], pageSize = 200) =>
  ({ cursors }: { cursors: Record<string, number> }): SyncPullResult => {
    const rest = ops.filter((feedOp) => feedOp.seq > (cursors["team:A"] ?? 0));
    return {
      kind: "ok",
      accessVersion: 1,
      scopes: [
        { scopeKey: "team:A", ops: rest.slice(0, pageSize), hasMore: rest.length > pageSize },
      ],
    };
  };

const queued = (operationId: string): OutboxItem => ({
  operationId,
  fn: "issues:update",
  args: { operationId },
  scopeKey: "team:A",
  createdAt: 1,
  attempts: 0,
});

describe("applyPulled writes a reply as one checked batch", () => {
  it("commits 500 pulled operations over 3 pages in 3 transactions and reads no row one by one", async () => {
    const w = watched(new MemoryLocalStore());
    const { engine, transport } = setup(1000, { store: w.store });
    await warm(w.store, 1, { "team:A": 0 });
    const ops = Array.from({ length: 500 }, (_, index) =>
      op({
        seq: index + 1,
        operationId: `op-${index + 1}`,
        rootId: `i${index + 1}`,
        entityId: `i${index + 1}`,
        patch: { priority: 1 },
        rootRev: 2,
      }),
    );
    await w.store.applyBatch({
      upserts: ops.map((feedOp) =>
        localRow("issues", feedOp.entityId, "team:A", 1, { priority: 0 }),
      ),
      deletes: [],
    });
    transport.onPull = feed(ops);
    w.calls.clear();

    await engine.syncOnce();

    expect(w.count("applyBatchChecked")).toBe(3);
    expect(w.count("getRows")).toBe(3);
    expect(w.count("getRow")).toBe(2); // `lastSyncedAt` and `docMovePending`, not a pulled operation
    expect((await w.store.getCursors())["team:A"]).toBe(500);
    expect((await w.store.getRow("issues", "i500"))?.data.priority).toBe(1);
  });

  for (const [name, make] of stores) {
    describe(`over the ${name}`, () => {
      async function ready() {
        const w = watched(make());
        const x = setup(1000, { store: w.store });
        await warm(w.store, 1, { "team:A": 0 });
        return { ...x, w };
      }

      it("keeps an optimistic edit queued between the read and the write of a pulled update", async () => {
        const { engine, transport, w } = await ready();
        await w.store.applyBatch({
          upserts: [localRow("issues", "i1", "team:A", 1, { title: "Old", priority: 1 })],
          deletes: [],
        });
        transport.onPull = feed([op({ seq: 1, patch: { priority: 3 }, rootRev: 2 })]);
        // The same `rev` as the row: callers never bump it optimistically.
        w.onRead(async (n) => {
          if (n !== 1) return;
          await w.store.enqueue(
            queued("o1"),
            localRow("issues", "i1", "team:A", 1, { title: "Mine", priority: 1 }),
          );
        });

        await engine.syncOnce();

        const row = await w.store.getRow("issues", "i1");
        expect(row).toMatchObject({ rev: 2, data: { title: "Mine", priority: 3 } });
        expect(w.count("applyBatchChecked")).toBeGreaterThanOrEqual(2); // refused once, then committed
      });

      it("keeps a row enqueued between the read and the write of a hydration", async () => {
        const { engine, transport, w } = await ready();
        await w.store.applyBatch({
          upserts: [],
          deletes: [],
          hydrate: [{ rootKind: "issue", rootId: "i9", scopeKey: "team:A" }],
        });
        transport.onFetchRoot = () => ({
          kind: "ok",
          asOfSeq: 0,
          row: { id: "i9", scopeKey: "team:A", rev: 3, title: "Server" },
        });
        w.onRead(async (n) => {
          if (n !== 1) return;
          await w.store.enqueue(
            queued("o1"),
            localRow("issues", "i9", "team:A", 3, { title: "Mine" }),
          );
        });

        await engine.syncOnce();

        // Applied the other way round (the enqueue first), the row is as new as the server's.
        expect((await w.store.getRow("issues", "i9"))?.data.title).toBe("Mine");
        expect(await w.store.listPendingHydration()).toEqual([]);
      });
    });
  }

  it("falls back to one checked write per operation after five refused batches", async () => {
    const w = watched(new MemoryLocalStore());
    const { engine, transport } = setup(1000, { store: w.store });
    await warm(w.store, 1, { "team:A": 0 });
    await w.store.applyBatch({
      upserts: ["i1", "i2", "i3"].map((id) => localRow("issues", id, "team:A", 1, { priority: 0 })),
      deletes: [],
    });
    transport.onPull = feed(
      ["i1", "i2", "i3"].map((id, index) =>
        op({ seq: index + 1, rootId: id, entityId: id, patch: { priority: 5 }, rootRev: 2 }),
      ),
    );
    // A writer that never lets the batch through, for its first five reads only.
    w.onRead(async (n) => {
      if (n > 5) return;
      await w.store.enqueue(queued(`busy-${n}`), localRow("issues", `busy-${n}`, "team:A", 1));
    });
    w.calls.clear();

    await engine.syncOnce();

    expect(w.count("getRows")).toBe(5 + 3);
    for (const id of ["i1", "i2", "i3"]) {
      expect((await w.store.getRow("issues", id))?.data.priority).toBe(5);
    }
    expect((await w.store.getCursors())["team:A"]).toBe(3);
  });

  it("counts an unknown operation once however many of its writes were refused", async () => {
    const { engine, transport, store } = setup();
    await warm(store, 1, { "team:A": 0 });
    transport.onPull = feed([op({ seq: 1, entityKind: "mystery" })]);
    const getRows = store.getRows.bind(store);
    let reads = 0;
    // Refuses the batch five times, then the first single write of the fallback.
    store.getRows = async (keys) => {
      const read = await getRows(keys);
      reads += 1;
      if (reads <= 6) {
        await store.enqueue(
          queued(`busy-${reads}`),
          localRow("issues", `busy-${reads}`, "team:A", 1),
        );
      }
      return read;
    };

    await engine.syncOnce();

    expect(reads).toBe(7);
    expect(engine.getStatus().skippedOps).toBe(1);
  });

  it("ends the round, with nothing half applied, when a writer never lets an operation through", async () => {
    const w = watched(new MemoryLocalStore());
    const { engine, transport } = setup(1000, { store: w.store });
    await warm(w.store, 1, { "team:A": 0 });
    await w.store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 1, { priority: 0 })],
      deletes: [],
    });
    transport.onPull = feed([op({ seq: 1, patch: { priority: 5 }, rootRev: 2 })]);
    let busy = 0;
    w.onRead(async () => {
      busy += 1;
      await w.store.enqueue(
        queued(`busy-${busy}`),
        localRow("issues", `busy-${busy}`, "team:A", 1),
      );
    });

    await engine.syncOnce();

    expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    expect((await w.store.getRow("issues", "i1"))?.data.priority).toBe(0);
    expect((await w.store.getCursors())["team:A"]).toBe(0);
  });

  it("applies what was pulled when a push failed for a reason of the server's", async () => {
    const w = watched(new MemoryLocalStore());
    const { engine, transport } = setup(1000, { store: w.store });
    await warm(w.store, 1, { "team:A": 0 });
    await w.store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 1, { priority: 0 })],
      deletes: [],
    });
    await w.store.enqueue(queued("stuck"));
    transport.onPull = feed([op({ seq: 1, patch: { priority: 5 }, rootRev: 2 })]);
    transport.onCall = () => {
      throw Object.assign(new Error("down"), { code: "INTERNAL" });
    };

    await engine.syncOnce();

    // The checked path serves the failed-push branch of `pass` too.
    expect((await w.store.getRow("issues", "i1"))?.data.priority).toBe(5);
    expect(w.count("applyBatchChecked")).toBeGreaterThanOrEqual(1);
  });
});
