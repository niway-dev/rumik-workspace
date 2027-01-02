import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { erasePersonBatch } from "./lib/importedPeople";

// See docs/features/data-export-and-deletion.md.

/** Expired people one run looks at, and links one run unlinks. */
export const PEOPLE_PRUNE_BATCH_SIZE = 20;
export const PEOPLE_PRUNE_LINKS = 200;

export const pruneExpiredPeople = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number; more: boolean }> => {
    const now = Date.now();
    const expired = await ctx.db
      .query("importedPeople")
      .withIndex("by_expires", (q) => q.lte("expiresAt", now))
      .take(PEOPLE_PRUNE_BATCH_SIZE);
    let deleted = 0;
    let budget = PEOPLE_PRUNE_LINKS;
    for (const person of expired) {
      if (budget <= 0) break;
      const batch = await erasePersonBatch(ctx.db, person, budget);
      budget -= batch.links.length;
      if (batch.done) deleted += 1;
    }
    const more = deleted < expired.length || expired.length === PEOPLE_PRUNE_BATCH_SIZE;
    if (more) {
      await ctx.scheduler.runAfter(0, internal.importedPeopleRetention.pruneExpiredPeople, {});
    }
    return { deleted, more };
  },
});
