import { describe, expect, it } from "vitest";
import { settle, setup } from "./helpers";

describe("syncEngine request coalescing", () => {
  // See "The drain releases the in-flight slot itself" in docs/features/scoped-sync.md. The gap moves
  // with the code under it, so every offset is tried instead of one.
  it("serves a write queued at any microtask while a round finishes", async () => {
    const lost: number[] = [];
    for (let offset = 0; offset < 400; offset += 1) {
      const { transport, engine } = setup();
      engine.start();
      void engine.syncOnce();
      for (let tick = 0; tick < offset; tick += 1) await Promise.resolve();
      void engine.write({
        fn: "issues:createIssue",
        args: { id: "i1" },
        scopeKey: "team:A",
        operationId: "op",
      });
      await settle();
      await engine.idle();
      await settle();
      if (transport.calls.length !== 1) lost.push(offset);
      engine.stop();
      await engine.idle();
    }
    expect(lost).toEqual([]);
  });
});
