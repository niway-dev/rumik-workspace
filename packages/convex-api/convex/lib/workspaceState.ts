import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "./errors";

export function isWorkspaceActive(
  workspace: Doc<"workspaces"> | null,
): workspace is Doc<"workspaces"> {
  return workspace !== null && workspace.deletion === undefined;
}

export async function isPurging(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
): Promise<boolean> {
  const workspace = await db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
  return workspace?.deletion?.purgingAt !== undefined;
}

export async function findActiveWorkspace(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
): Promise<Doc<"workspaces"> | null> {
  const workspace = await db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
  return isWorkspaceActive(workspace) ? workspace : null;
}

export async function requireActiveWorkspace(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
): Promise<Doc<"workspaces">> {
  const workspace = await findActiveWorkspace(db, workspaceId);
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
  return workspace;
}
