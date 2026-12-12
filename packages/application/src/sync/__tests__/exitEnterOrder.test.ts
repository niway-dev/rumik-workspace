import { describe, expect, it } from "vitest";
import { localRow, op, setup, warm } from "./helpers";
import type { SyncPullResult } from "@rumik/domain/repositories";

// A scope move writes `exit` in the old scope's feed and `enter` in the new scope's feed.
const exitOp = op({
  seq: 8,
  kind: "exit",
  scopeKey: "team:A",
  fromScopeKey: "team:A",
  rootRev: 4,
  patch: {},
});
const enterOp = op({
  seq: 3,
  kind: "enter",
  scopeKey: "team:B",
  fromScopeKey: "team:A",
  rootRev: 4,
  patch: { id: "i1", scopeKey: "team:B", rev: 4, title: "Moved" },
});

async function run(order: "exit-first" | "enter-first", startInA = true) {
  const { store, transport, engine } = setup();
  await warm(store, 1, { "team:A": 7, "team:B": 2 });
  if (startInA) {
    await store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 3, { title: "Old" })],
      deletes: [],
    });
  }
  const a = { scopeKey: "team:A", ops: [exitOp], hasMore: false };
  const b = { scopeKey: "team:B", ops: [enterOp], hasMore: false };
  transport.onPull = (): SyncPullResult => ({
    kind: "ok",
    accessVersion: 1,
    scopes: order === "exit-first" ? [a, b] : [b, a],
  });
  await engine.syncOnce();
  return store;
}

describe("exitEnterOrder", () => {
  it("exitEnterOrder exit then enter", async () => {
    const store = await run("exit-first");
    const row = await store.getRow("issues", "i1");
    expect(row).toMatchObject({ scopeKey: "team:B", rev: 4 });
    expect(row?.data.title).toBe("Moved");
    expect(await store.getCursors()).toEqual({ "team:A": 8, "team:B": 3 });
  });

  it("exitEnterOrder enter then exit", async () => {
    const store = await run("enter-first");
    const row = await store.getRow("issues", "i1");
    expect(row).toMatchObject({ scopeKey: "team:B", rev: 4 });
    expect(row?.data.title).toBe("Moved");
    expect(await store.getCursors()).toEqual({ "team:A": 8, "team:B": 3 });
  });

  it("exitEnterOrder ignores an exit whose fromScopeKey does not match the row", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 7 });
    await store.applyBatch({ upserts: [localRow("issues", "i1", "team:C", 3)], deletes: [] });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [{ scopeKey: "team:A", ops: [exitOp], hasMore: false }],
    });
    await engine.syncOnce();
    expect(await store.getRow("issues", "i1")).not.toBeNull();
    expect((await store.getCursors())["team:A"]).toBe(8);
  });

  it("exitEnterOrder keeps the move summary of an enter out of the row", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:B": 2 });
    const summarized = {
      ...enterOp,
      patch: { ...enterOp.patch, move: { fromTeam: { id: "A", name: "Team A" } } },
    };
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [{ scopeKey: "team:B", ops: [summarized], hasMore: false }],
    });
    await engine.syncOnce();
    const row = await store.getRow("issues", "i1");
    expect(row?.data.title).toBe("Moved");
    expect(row?.data).not.toHaveProperty("move");
  });
});
