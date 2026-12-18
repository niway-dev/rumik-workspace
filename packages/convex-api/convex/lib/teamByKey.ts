import { scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import type { ReadCtx } from "../model/shared";
import { appError } from "./errors";
import type { Access } from "./guard";
import { canRead } from "./policy";

/**
 * The live team behind `teamKey` the caller can read; unknown, archived, or outside the key's cut
 * is `NOT_FOUND` (the same answer, so a key never learns which teams exist). Shared by the agent
 * routes that take a team key, in `model/agentTracker` and `model/agentDocs`.
 */
export async function readableTeamByKey(
  ctx: ReadCtx,
  access: Access,
  teamKey: string,
): Promise<Doc<"teams">> {
  const team = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId).eq("key", teamKey))
    .first();
  if (team === null || team.archivedAt !== undefined || !canRead(access, scopeKey.team(team.id))) {
    throw appError("NOT_FOUND", "Team not found");
  }
  return team;
}
