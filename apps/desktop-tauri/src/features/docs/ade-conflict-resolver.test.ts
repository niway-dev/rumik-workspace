import { describe, expect, it, vi } from "vitest";
import { createClaudeResolver } from "./ade-conflict-resolver";

describe("createClaudeResolver", () => {
  it("sends the fenced prompt, with the three versions, to the sandboxed runner", async () => {
    const run = vi.fn(async () => "INTENT: a\nINTENT: b\n=== MERGED ===\nx");
    const resolver = createClaudeResolver(run);
    expect(resolver).toMatchObject({ id: "claude", label: "Resolve with Claude" });
    const out = await resolver.resolve({
      base: "BASE-TEXT",
      mine: "MINE-TEXT",
      theirs: "THEIRS-TEXT",
    });
    expect(out).toContain("=== MERGED ===");
    const prompt = (run.mock.calls[0] as unknown as [string])[0];
    for (const text of ["BASE-TEXT", "MINE-TEXT", "THEIRS-TEXT"]) expect(prompt).toContain(text);
  });

  it("drops the answer when the request was aborted meanwhile", async () => {
    const controller = new AbortController();
    const resolver = createClaudeResolver(async () => {
      controller.abort();
      return "late";
    });
    await expect(
      resolver.resolve({ base: "a", mine: "b", theirs: "c" }, { signal: controller.signal }),
    ).rejects.toThrow(/cancelled/);
  });

  it("passes a runner failure through", async () => {
    const resolver = createClaudeResolver(async () => {
      throw new Error("The AI CLI took longer than 30 seconds.");
    });
    await expect(resolver.resolve({ base: "", mine: "", theirs: "" })).rejects.toThrow(
      /30 seconds/,
    );
  });
});
