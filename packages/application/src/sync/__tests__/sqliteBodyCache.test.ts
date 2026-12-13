import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { TransportError, setup, warm } from "./helpers";

// AC6 end to end: the engine over the web's SQLite store, with a body cap of one. An evicted body
// keeps its head, so offline `openBody` refuses instead of handing an editor an empty document.
const sqlite3 = await sqlite3InitModule();

function serverBody(rootId: string, rev: number) {
  return { rev, headRev: rev, schemaVersion: 1, scopeKey: "team:A", content: { text: rootId } };
}

describe("openBody over the SQLite store with a bounded body cache", () => {
  async function ready() {
    const store = SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"), { maxBodies: 1 });
    const x = setup(1000, { store });
    await warm(store, 1, { "team:A": 3 });
    await store.applyBatch({
      upserts: [],
      deletes: [],
      childHeads: ["i1", "i2"].map((rootId) => ({
        rootId,
        child: "body" as const,
        headRev: 4,
        scopeKey: "team:A",
      })),
    });
    x.transport.onQuery = (_name, args) => serverBody(String(args.rootId), 4);
    return { ...x, store };
  }

  it("evicts the older body, refetches it online, and fails OFFLINE when it cannot", async () => {
    const { engine, transport, store } = await ready();
    expect((await engine.openBody("i1"))?.content).toEqual({ text: "i1" });
    expect((await engine.openBody("i2"))?.content).toEqual({ text: "i2" });
    expect(await store.getRow("bodies", "i1")).toBeNull();
    expect(await store.getChildHead("i1", "body")).toBe(4);

    // Online again: fetched, not empty.
    const before = transport.queries.length;
    expect((await engine.openBody("i1"))?.content).toEqual({ text: "i1" });
    expect(transport.queries.length).toBe(before + 1);

    // Offline: the body the cap dropped is refused, the one still cached is served.
    transport.onQuery = () => {
      throw new TransportError("OFFLINE", "You are offline");
    };
    await expect(engine.openBody("i2")).rejects.toMatchObject({ code: "OFFLINE" });
    expect((await engine.openBody("i1"))?.content).toEqual({ text: "i1" });
  });
});
