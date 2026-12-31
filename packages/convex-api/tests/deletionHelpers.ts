import type { TestConvex } from "./helpers";

export const DAY_MS = 24 * 60 * 60_000;

/** Puts the workspace row in the waiting period, as a deletion request does. */
export async function markDeleting(t: TestConvex, workspaceId: string): Promise<void> {
  const now = Date.now();
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
      .first();
    if (row === null) throw new Error("no such workspace");
    await ctx.db.patch(row._id, {
      deletion: { requestedAt: now, purgeAfter: now + 14 * DAY_MS },
    });
  });
}
