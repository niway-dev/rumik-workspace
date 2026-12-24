import { describe, expect, it } from "vitest";
import { settle, setup } from "./helpers";

describe("syncEngine request coalescing", () => {
  // A request that arrives while a drain is finishing must start a round. The drain looks at its
  // "one more round" flag for the last time a few microtasks before it lets go of the in-flight
  // promise; a request in that gap used to set the flag and wait for a round that never came, so the
  // write stayed in the outbox until the next sync event. The gap moves with the code under it, so
  // every offset is tried instead of one.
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
