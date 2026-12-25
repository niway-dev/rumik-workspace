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

  const discarding = (...failures: unknown[]) => {
    const sent: Record<string, unknown>[] = [];
    const client = {
      mutation: async (_ref: unknown, args: Record<string, unknown>) => {
        sent.push(args);
        const failure = failures.shift();
        if (failure !== undefined) throw failure;
      },
    } as unknown as DocMergeClient;
    return { sent, discard: docMergeDeps(client, "ws1").discardChangeset };
  };

  it("says a draft is discarded because it was published, and nothing when the member asked", async () => {
    const { sent, discard } = discarding();
    await discard("cs1", 7, "published");
    await discard("cs2", 7);
    expect(sent[0]).toMatchObject({ changesetId: "cs1", reason: "published" });
    expect(sent[1]).not.toHaveProperty("reason");
  });

  it.each([
    "Server Error\nArgumentValidationError: Object contains extra field `reason`",
    "[CONVEX M(changesets:discardChangeset)] [Request ID: abc] Server Error",
  ])("closes the draft on a server that does not take the reason yet: %s", async (message) => {
    const { sent, discard } = discarding(new Error(message));
    await discard("cs1", 7, "published");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      changesetId: "cs1",
      expectedSavedAt: 7,
      operationId: sent[0]!.operationId,
    });
    expect(sent[1]).not.toHaveProperty("reason");
  });

  it.each([conflict("DRAFT_MOVED"), new Error("Failed to fetch")])(
    "does not retry any other failure: %s",
    async (moved) => {
      const { sent, discard } = discarding(moved);
      await expect(discard("cs1", 7, "published")).rejects.toBe(moved);
      expect(sent).toHaveLength(1);
    },
  );
});
