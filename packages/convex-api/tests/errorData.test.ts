import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { appError, errorCopy, errorData, errorMessage } from "../convex/lib/errors";

describe("errorData", () => {
  it("reads an application error and its copy", () => {
    const error = appError("CONFLICT", "taken", { opSeq: 3 });
    expect(errorData(error)).toEqual({ code: "CONFLICT", message: "taken", opSeq: 3 });
    expect(errorMessage(error)).toBe("That name or key is already taken.");
  });

  it("keeps the failing field and words a conflict by it", () => {
    const slug = appError("CONFLICT", "Slug is already taken", { field: "slug" });
    expect(errorData(slug)).toEqual({
      code: "CONFLICT",
      message: "Slug is already taken",
      field: "slug",
    });
    expect(errorMessage(slug)).toBe("This URL is already in use.");

    const key = appError("CONFLICT", "Team key is already taken", { field: "key" });
    expect(errorMessage(key)).toBe("That team key is already in use.");
  });

  it("falls back to the code's copy for a field it has no copy for", () => {
    const other = appError("CONFLICT", "taken", { field: "unknown" });
    expect(errorData(other)?.field).toBe("unknown");
    expect(errorMessage(other)).toBe("That name or key is already taken.");
    expect(errorCopy("CONFLICT", "taken")).toBe("That name or key is already taken.");
    expect(errorCopy("CONFLICT", "taken", "slug")).toBe("This URL is already in use.");
  });

  it("ignores a field that is not a string", () => {
    const bad = appError("CONFLICT", "taken", { field: 3 });
    expect(errorData(bad)).toEqual({ code: "CONFLICT", message: "taken" });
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
