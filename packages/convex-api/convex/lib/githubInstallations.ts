import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

/**
 * The workspace's installations in use (every row that is not `removed`), oldest first. A workspace
 * holds one per GitHub account it connected.
 */
export async function liveInstallations(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
): Promise<Doc<"githubInstallations">[]> {
  const rows = await db
    .query("githubInstallations")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .collect();
  return rows
    .filter((row) => row.status !== "removed")
    .sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime);
}
