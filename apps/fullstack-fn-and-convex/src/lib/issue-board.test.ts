import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { publishErrorMessage } from "./issue-board";

describe("publishErrorMessage", () => {
  const conflict = (reason: string, opSeq?: number) =>
    new ConvexError({ code: "CONFLICT", message: "x", reason, ...(opSeq ? { opSeq } : {}) });

  it("reads a Convex error through the shared publish copy", () => {
    expect(publishErrorMessage(conflict("stale", 2))).toBe(
      "This issue changed after you drafted the change. Change 2",
    );
    expect(publishErrorMessage(conflict("empty"))).toBe("This draft has no changes.");
  });

  it("falls back to the generic copy for any other error", () => {
    expect(publishErrorMessage(new ConvexError({ code: "FORBIDDEN", message: "x" }))).toBe(
      "You don't have permission to do that.",
    );
    expect(
      publishErrorMessage(new ConvexError({ code: "ACCESS_LOST", message: "x", opSeq: 3 })),
    ).toBe("You lost access to this team. Change 3");
    expect(publishErrorMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});
