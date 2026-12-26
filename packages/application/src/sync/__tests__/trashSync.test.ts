import { describe, expect, it } from "vitest";
import { emptyPull, setup, warmCurrent } from "./helpers";

describe("a root the server no longer has", () => {
  it.each([
    ["issue", "issues"],
    ["doc", "docs"],
  ])(
    "leaves no %s row, body or child head behind when its hydrate answers gone",
    async (kind, table) => {
      const { store, transport, engine } = setup();
      await warmCurrent(store, 1, { ws: 1 });
      transport.onPull = () => emptyPull(1, ["ws"]);
      await store.applyBatch({
        upserts: [
          { table: "bodies", id: "r1", scopeKey: "ws", rev: 1, data: { content: "secret" } },
        ],
        deletes: [],
        childHeads: [{ rootId: "r1", child: "body", headRev: 4, scopeKey: "ws" }],
        hydrate: [{ rootKind: kind, rootId: "r1", scopeKey: "ws" }],
      });
      transport.onFetchRoot = () => ({ kind: "gone" });

      await engine.syncOnce();

      expect(await store.getRow(table, "r1")).toBeNull();
      expect(await store.getRow("bodies", "r1")).toBeNull();
      expect(await store.getChildHead("r1", "body")).toBeNull();
      expect(await store.listPendingHydration()).toEqual([]);
    },
  );
});
