import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { docMergeDeps, type DocMergeClient } from "../doc-merge-deps";

describe("docMergeDeps", () => {
  const { deps } = docMergeDeps({} as DocMergeClient, "ws1");
  const conflict = (reason?: string) =>
    new ConvexError({ code: "CONFLICT", message: "no", ...(reason && { reason }) });

  it("retries a lost race, and not a document that only changes when a person publishes", () => {
    expect(deps.isConflict(conflict())).toBe(true);
    expect(deps.isConflict(conflict("OT_ACTIVE"))).toBe(true);
    expect(deps.isConflict(conflict("PUBLISH_MODE"))).toBe(false);
  });
});
