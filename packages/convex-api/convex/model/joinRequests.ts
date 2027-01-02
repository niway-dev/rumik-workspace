import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import type { Access, AppendOperationInput } from "../lib/guard";
import { requireMemberActor, requireTeamManager } from "./access";
import { bumpMember, findTeamMember, loadTeam, writeTeamMember } from "./teams";

const MAX_MESSAGE_LENGTH = 500;

type ReadCtx = {
  db: GenericDatabaseReader<DataModel>;
  sys: { db: GenericDatabaseReader<DataModel> };
};
type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: {
    db: GenericDatabaseWriter<DataModel>;
    appendOperation: (op: AppendOperationInput) => Promise<unknown>;
    bumpAccessVersion: (memberId: string) => Promise<number>;
  };
};

/** The live team of this workspace, else `NOT_FOUND`. */
async function loadLiveTeam(ctx: ReadCtx, access: Access, teamId: string): Promise<Doc<"teams">> {
  const team = await loadTeam(ctx, access, teamId);
  if (team.archivedAt !== undefined) throw appError("NOT_FOUND", "Team not found");
  return team;
}

/** A member who is not in the team: no row, or an archived one. */
async function isInTeam(ctx: ReadCtx, access: Access, teamId: string, memberId: string) {
  const row = await findTeamMember(ctx, access, teamId, memberId);
  return { row, inTeam: row !== null && row.archivedAt === undefined };
}

/** Active member who is not in the team. One pending request per member and team. */
export async function requestToJoinTeam(
  ctx: WriteCtx,
  access: Access,
  input: { teamId: string; message?: string },
): Promise<{ requestId: string }> {
  requireMemberActor(access);
  const team = await loadLiveTeam(ctx, access, input.teamId);
  const message = input.message?.trim();
  if (message !== undefined && message.length > MAX_MESSAGE_LENGTH) {
    throw appError("VALIDATION", `message must be at most ${MAX_MESSAGE_LENGTH} characters`, {
      field: "message",
    });
  }
  if ((await isInTeam(ctx, access, team.id, access.member.id)).inTeam) {
    throw appError("ALREADY_MEMBER", "You are already in this team");
  }
  const mine = await ctx.sys.db
    .query("teamJoinRequests")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("memberId", access.member.id),
    )
    .collect();
  if (mine.some((row) => row.teamId === team.id && row.status === "pending")) {
    throw appError("CONFLICT", "You already asked to join this team");
  }
  const id = newLogicalId();
  await ctx.sys.db.insert("teamJoinRequests", {
    id,
    workspaceId: access.workspaceId,
    teamId: team.id,
    memberId: access.member.id,
    ...(message === undefined || message === "" ? {} : { message }),
    status: "pending",
    createdAt: Date.now(),
  });
  return { requestId: id };
}

async function loadRequest(ctx: ReadCtx, access: Access, requestId: string) {
  const row = await ctx.sys.db
    .query("teamJoinRequests")
    .withIndex("by_logical_id", (q) => q.eq("id", requestId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Join request not found");
  }
  return row;
}

/** The requester, while pending. Deletes the row: the table is never synced, so nothing else records it. */
export async function cancelJoinRequest(
  ctx: WriteCtx,
  access: Access,
  input: { requestId: string },
): Promise<null> {
  requireMemberActor(access);
  const row = await loadRequest(ctx, access, input.requestId);
  // Another member's request is not revealed.
  if (row.memberId !== access.member.id) throw appError("NOT_FOUND", "Join request not found");
  if (row.status !== "pending") throw appError("CONFLICT", "The request was already decided");
  await ctx.sys.db.delete(row._id);
  return null;
}

/** The caller's own requests, newest first. `decidedBy` is never returned. */
export async function listMyJoinRequests(ctx: ReadCtx, access: Access) {
  requireMemberActor(access);
  const rows = await ctx.sys.db
    .query("teamJoinRequests")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("memberId", access.member.id),
    )
    .collect();
  const result = [];
  for (const row of rows.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))) {
    const team = await ctx.db
      .query("teams")
      .withIndex("by_logical_id", (q) => q.eq("id", row.teamId))
      .first();
    result.push({
      requestId: row.id,
      teamId: row.teamId,
      teamName: team?.name ?? "",
      status: row.status,
      message: row.message ?? null,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt ?? null,
    });
  }
  return result;
}

/** Pending requests for one team, oldest first. Lead of that team or admin. */
export async function listTeamJoinRequests(
  ctx: ReadCtx,
  access: Access,
  input: { teamId: string },
) {
  requireMemberActor(access);
  const team = await loadLiveTeam(ctx, access, input.teamId);
  requireTeamManager(access, team.id);
  const rows = await ctx.sys.db
    .query("teamJoinRequests")
    .withIndex("by_ws_team_status", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", team.id).eq("status", "pending"),
    )
    .collect();
  const result = [];
  for (const row of rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", row.memberId))
      .first();
    result.push({
      requestId: row.id,
      memberId: row.memberId,
      displayName: member?.displayName ?? "",
      message: row.message ?? null,
      createdAt: row.createdAt,
    });
  }
  return result;
}

/**
 * Lead of the request's team or admin. Order: unknown request, not a manager, not pending. Approving
 * then needs the requester to be active (`MEMBER_REVOKED`) and not in the team yet (`ALREADY_MEMBER`,
 * the request stays pending), adds the `teamMembers` row (or revives an archived one) and raises the
 * requester's access version. Declining skips those two checks, so a request whose requester was
 * removed or suspended can still be cleared.
 */
export async function decideJoinRequest(
  ctx: WriteCtx,
  access: Access,
  input: { requestId: string; approve: boolean },
): Promise<null> {
  requireMemberActor(access);
  const request = await loadRequest(ctx, access, input.requestId);
  const team = await loadLiveTeam(ctx, access, request.teamId);
  requireTeamManager(access, team.id);
  if (request.status !== "pending") throw appError("CONFLICT", "The request was already decided");

  if (input.approve) {
    const requester = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", request.memberId))
      .first();
    if (requester === null || requester.status !== "active") {
      throw appError("MEMBER_REVOKED", "The requester is not an active member");
    }
    const { row, inTeam } = await isInTeam(ctx, access, team.id, requester.id);
    if (inTeam) throw appError("ALREADY_MEMBER", "The requester is already in this team");
    await writeTeamMember(ctx, access, team.id, requester.id, row, "member");
    await bumpMember(ctx, requester, ctx.sys.bumpAccessVersion);
  }
  await ctx.sys.db.patch(request._id, {
    status: input.approve ? "approved" : "declined",
    decidedBy: access.member.id,
    decidedAt: Date.now(),
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: input.approve ? "join_request.approved" : "join_request.declined",
    ...auditActorOf(access),
    target: { kind: "join_request", id: request.id },
    outcome: "success",
    metadata: { teamId: team.id, memberId: request.memberId },
  });
  return null;
}
