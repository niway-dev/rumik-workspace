import type { FeedOp, ILocalStore } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { localRow, op, setup, warm } from "./helpers";

// The shape `syncPull` gives an operation the reader may no longer see.
const exit = (overrides: Partial<FeedOp>) =>
  op({ kind: "exit", fromScopeKey: overrides.scopeKey ?? "team:A", patch: {}, ...overrides });

async function pullOps(
  ops: FeedOp[],
  { scopeKey = "team:A", cursor = 0, seed = async (_store: ILocalStore) => {} } = {},
) {
  const { store, transport, engine } = setup();
  await warm(store, 1, { [scopeKey]: cursor });
  await seed(store);
  transport.onPull = ({ cursors }) => ({
    kind: "ok",
    accessVersion: 1,
    scopes: [{ scopeKey, ops: ops.filter((o) => o.seq > cursors[scopeKey]!), hasMore: false }],
  });
  await engine.syncOnce();
  return { store, transport, engine };
}

const fetched = (log: string[]) => log.filter((entry) => entry.startsWith("fetchRoot:"));

describe("feedExits", () => {
  const moved = [
    exit({ seq: 8, operationId: "a", rootRev: 2 }),
    exit({ seq: 9, operationId: "b", rootRev: 3 }),
    exit({ seq: 10, operationId: "c", rootRev: 4 }),
  ];

  it("removes an item and its body from a replica that held it", async () => {
    const { store } = await pullOps(moved, {
      cursor: 7,
      seed: async (held) => {
        await held.applyBatch({
          upserts: [
            localRow("issues", "i1", "team:A", 1, { title: "Held" }),
            localRow("bodies", "i1", "team:A", 1),
          ],
          deletes: [],
        });
      },
    });
    expect(await store.getRow("issues", "i1")).toBeNull();
    expect(await store.getRow("bodies", "i1")).toBeNull();
    expect((await store.getCursors())["team:A"]).toBe(10);
  });

  it("leaves a replica that never held the item clean", async () => {
    const { store, transport } = await pullOps(moved);
    expect(await store.getRow("issues", "i1")).toBeNull();
    expect(await store.listPendingHydration()).toEqual([]);
    expect(fetched(transport.log)).toEqual([]);
    expect((await store.getCursors())["team:A"]).toBe(10);
  });

  it("never fetches a hidden notification, however many later operations it has", async () => {
    const notification = { rootKind: "notification", entityKind: "notification" };
    const own = { ...notification, scopeKey: "user:m1", rootId: "n1", entityId: "n1" };
    const { store, transport, engine } = await pullOps(
      [exit({ ...own, seq: 1, rootRev: 1 }), exit({ ...own, seq: 2, rootRev: 2 })],
      { scopeKey: "user:m1" },
    );
    await engine.syncOnce();
    expect(await store.getRow("notifications", "n1")).toBeNull();
    expect(await store.listPendingHydration()).toEqual([]);
    expect(fetched(transport.log)).toEqual([]);
  });

  it("fetches a revoked grant once for its final archive and ends clean", async () => {
    const grant = { rootKind: "docGrant", entityKind: "docGrant", rootId: "g1", entityId: "g1" };
    const { store, transport, engine } = await pullOps([
      exit({ ...grant, seq: 1, rootRev: 1 }),
      op({ ...grant, seq: 2, rootRev: 2, kind: "archive", patch: { docStatus: "revoked" } }),
    ]);
    await engine.syncOnce();
    expect(await store.getRow("docGrants", "g1")).toBeNull();
    expect(await store.listPendingHydration()).toEqual([]);
    expect(fetched(transport.log)).toEqual(["fetchRoot:g1"]);
  });
});
