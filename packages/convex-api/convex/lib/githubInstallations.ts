import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

/** The workspace's current installation (the one row that is not `removed`), or `null`. */
export async function currentInstallation(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
): Promise<Doc<"githubInstallations"> | null> {
  const rows = await db
    .query("githubInstallations")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .collect();
  return rows.find((row) => row.status !== "removed") ?? null;
}
