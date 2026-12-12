import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { appError, errorData, errorMessage } from "../convex/lib/errors";

describe("errorData", () => {
  it("reads an application error and its copy", () => {
    const error = appError("CONFLICT", "taken", { opSeq: 3 });
    expect(errorData(error)).toEqual({ code: "CONFLICT", message: "taken", opSeq: 3 });
    expect(errorMessage(error)).toBe("That name or key is already taken.");
  });

  it("recognises an error made by another copy of the convex package", () => {
    // An app's own `ConvexError` is not an instance of this package's: only the marker is shared.
    class ForeignConvexError extends Error {
      name = "ConvexError";
      [Symbol.for("ConvexError")] = true;
      constructor(readonly data: unknown) {
        super("foreign");
      }
    }
    const foreign = new ForeignConvexError({ code: "CONFLICT", message: "x" });
    expect(foreign instanceof ConvexError).toBe(false);
    expect(errorData(foreign)?.code).toBe("CONFLICT");
  });

  it("returns null for anything else", () => {
    expect(errorData(new Error("x"))).toBeNull();
    expect(errorData({ data: { code: "CONFLICT", message: "x" } })).toBeNull();
    expect(errorData(null)).toBeNull();
    expect(errorMessage(new Error("x"))).toBe("Something went wrong. Try again.");
  });
});
