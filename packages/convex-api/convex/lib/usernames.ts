import { numberedUsername, suggestUsername } from "@rumik/domain/people";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

type Db = GenericDatabaseReader<DataModel>;

export async function memberByUsername(
  db: Db,
  workspaceId: string,
  username: string,
): Promise<Doc<"members"> | null> {
  const rows = await db
    .query("members")
    .withIndex("by_ws_username", (q) => q.eq("workspaceId", workspaceId).eq("username", username))
    .collect();
  return rows.find((row) => row.status !== "removed") ?? null;
}

export async function freeUsername(
  db: Db,
  workspaceId: string,
  displayName: string,
): Promise<string> {
  const base = suggestUsername(displayName);
  for (let attempt = 1; ; attempt += 1) {
    const username = numberedUsername(base, attempt);
    if ((await memberByUsername(db, workspaceId, username)) === null) return username;
  }
}
