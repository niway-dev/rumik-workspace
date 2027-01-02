import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import {
  appError,
  errorCopy,
  errorData,
  errorMessage,
  sprintErrorMessage,
  uploadErrorMessage,
} from "../convex/lib/errors";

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

  it("words a conflict by its reason without changing other conflicts", () => {
    const demoteFirst = appError("CONFLICT", "raw", { reason: "demoteFirst" });
    expect(errorData(demoteFirst)).toEqual({
      code: "CONFLICT",
      message: "raw",
      reason: "demoteFirst",
    });
    expect(errorMessage(demoteFirst)).toBe("Change this owner's role first, then remove them.");
    expect(errorCopy("CONFLICT", "raw", undefined, undefined, undefined, "demoteFirst")).toBe(
      "Change this owner's role first, then remove them.",
    );

    const unknownReason = appError("CONFLICT", "taken", { reason: "other" });
    expect(errorMessage(unknownReason)).toBe("That name or key is already taken.");
    expect(errorMessage(appError("CONFLICT", "taken"))).toBe("That name or key is already taken.");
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

  it("preserves specific TRIAL_LIMIT_REACHED copy per resource instead of overwriting with BYOC text", () => {
    const cases = [
      {
        resource: "workspaces",
        limit: 1,
        pattern: /Your plan allows.*1 workspace\b/i,
      },
      {
        resource: "members",
        limit: 3,
        pattern: /Your plan allows.*3 members \(including pending invitations\)/i,
      },
      {
        resource: "teams",
        limit: 2,
        pattern: /Your plan allows.*2 teams per workspace/i,
      },
      {
        resource: "issues",
        limit: 500,
        pattern: /Your plan allows.*500 issues\b/i,
      },
      {
        resource: "docs",
        limit: 50,
        pattern: /Your plan allows.*50 docs\b/i,
      },
      {
        resource: "agents",
        limit: 0,
        pattern: /does not include agent keys.*Rumik Cloud Pro/i,
      },
    ];
    for (const { resource, limit, pattern } of cases) {
      const err = appError("TRIAL_LIMIT_REACHED", "ignored when resource is known", {
        resource,
        limit,
      });
      expect(errorData(err)).toMatchObject({ code: "TRIAL_LIMIT_REACHED", resource, limit });
      const msg = errorMessage(err);
      expect(msg).toMatch(pattern);
      expect(msg).not.toMatch(/own Rumik server/i);
    }

    // Callers with only (code, message) (e.g. outbox rows) keep the server's specific limit copy.
    expect(
      errorCopy(
        "TRIAL_LIMIT_REACHED",
        "Your plan allows at most 50 docs per workspace. Rumik Cloud Pro, in early access, has higher limits.",
      ),
    ).toMatch(/50 docs/i);

    // An empty message with no resource falls back to the generic plan copy, not BYOC.
    const fallback = errorCopy("TRIAL_LIMIT_REACHED", "");
    expect(fallback).toMatch(/limit of its plan/i);
    expect(fallback).not.toMatch(/own Rumik server/i);
  });
});

describe("uploadErrorMessage", () => {
  it("shows an upload refusal's own message", () => {
    const refusal = appError("VALIDATION", "An issue holds at most 25 images", { reason: "full" });
    expect(uploadErrorMessage(refusal)).toBe("An issue holds at most 25 images");
  });

  it("keeps the code's copy for any other application error", () => {
    expect(uploadErrorMessage(appError("FORBIDDEN", "raw"))).toBe(
      errorMessage(appError("FORBIDDEN", "raw")),
    );
  });

  it("shows the client's own refusal, and never the text of a raw error", () => {
    const own = Object.assign(new Error("Only PNG, JPEG, GIF and WebP images can be added."), {
      name: "ImageUploadError",
    });
    expect(uploadErrorMessage(own)).toBe("Only PNG, JPEG, GIF and WebP images can be added.");
    expect(uploadErrorMessage(new TypeError("Failed to fetch"))).toBe(
      "Something went wrong. Try again.",
    );
  });
});

describe("folder refusal reasons", () => {
  it("words folder refusals by their structured reason", () => {
    const cycle = appError("VALIDATION", "A folder cannot move into itself", {
      field: "parentFolderId",
      reason: "folderCycle",
    });
    expect(errorData(cycle)).toEqual({
      code: "VALIDATION",
      message: "A folder cannot move into itself",
      field: "parentFolderId",
      reason: "folderCycle",
    });
    expect(errorMessage(cycle)).toBe("A folder cannot move into itself or a folder inside it.");

    const depth = appError("VALIDATION", "Folders nest at most 8 levels", {
      field: "parentFolderId",
      reason: "folderDepth",
    });
    expect(errorMessage(depth)).toBe("Folders nest at most 8 levels");

    const scope = appError("VALIDATION", "The parent folder is not in this scope", {
      field: "parentFolderId",
      reason: "folderScope",
    });
    expect(errorMessage(scope)).toBe("The parent folder is not in this scope");

    const name = appError("CONFLICT", "A folder with this name already exists here", {
      reason: "folderName",
    });
    expect(errorMessage(name)).toBe("A folder with this name already exists here.");
  });
});

describe("sprintErrorMessage", () => {
  it("shows the message of a refused sprint write", () => {
    expect(
      sprintErrorMessage(
        appError("VALIDATION", "These dates overlap another sprint of the team", {
          field: "startsOn",
        }),
      ),
    ).toBe("These dates overlap another sprint of the team");
    expect(sprintErrorMessage(appError("CONFLICT", "The sprint is closed"))).toBe(
      "The sprint is closed",
    );
  });

  it("keeps the code's copy for any other error", () => {
    expect(sprintErrorMessage(appError("FORBIDDEN", "raw"))).toBe(
      "You don't have permission to do that.",
    );
    expect(sprintErrorMessage(new TypeError("Failed to fetch"))).toBe(
      "Something went wrong. Try again.",
    );
  });
});
