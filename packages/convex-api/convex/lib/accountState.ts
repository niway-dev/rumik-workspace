import type { DatabaseReader } from "../_generated/server";

// See docs/features/data-export-and-deletion.md.

export async function hasDeletionRecord(
  db: DatabaseReader,
  tokenIdentifier: string,
): Promise<boolean> {
  const userId = tokenIdentifier.slice(tokenIdentifier.lastIndexOf("|") + 1);
  const deletion = await db
    .query("accountDeletions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  return deletion !== null;
}
