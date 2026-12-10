import { scopeKey, type Actor } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { appError } from "./errors";
import type { VerifiedIdentity } from "./identity";

/** `ctx.access` in a guarded function (`ctx.auth` stays Convex's own). */
export type Access = {
  workspaceId: string;
  member: Doc<"members">;
  /** `{ kind: "member", id: member.id }` */
  actor: Actor;
  accessVersion: number;
  /** `ws`, `user:<memberId>`, `team:<id>` for the caller's own teams, and every team for an admin. */
  readableScopes: ReadonlySet<string>;
  /** `ws`, `user:<memberId>` and `team:<id>` for the caller's own teams only. */
  writableScopes: ReadonlySet<string>;
  /** Memberships only: an admin's `teamIds` hold just the teams they belong to. */
  teamIds: ReadonlySet<string>;
  leadTeamIds: ReadonlySet<string>;
  /** True for owners too. */
  isOwner: boolean;
  isAdmin: boolean;
};

/**
 * Resolves the caller's access to one workspace. Order: workspace (NOT_FOUND), the one member row
 * that is not removed (two of them is INTERNAL, suspended is MEMBER_REVOKED), else FORBIDDEN with
 * no row at all and MEMBER_REVOKED with only removed rows; then live `teamMembers` rows.
 */
export async function computeAuth(
  db: DatabaseReader,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<Access> {
  const workspace = await db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");

  const live = await db
    .query("members")
    .withIndex("by_ws_user", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
    )
    .filter((q) => q.neq(q.field("status"), "removed"))
    .take(2);
  if (live.length > 1) throw appError("INTERNAL", "Two active member rows");
  const member = live[0];
  if (member === undefined) {
    const anyRow = await db
      .query("members")
      .withIndex("by_ws_user", (q) =>
        q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
      )
      .first();
    if (anyRow === null) throw appError("FORBIDDEN", "Not a member of this workspace");
    throw appError("MEMBER_REVOKED", "Membership was removed");
  }
  if (member.status === "suspended") throw appError("MEMBER_REVOKED", "Membership is suspended");

  const memberships = (
    await db
      .query("teamMembers")
      .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId).eq("memberId", member.id))
      .collect()
  ).filter((row) => row.archivedAt === undefined);

  const teamIds = new Set(memberships.map((row) => row.teamId));
  const leadTeamIds = new Set(
    memberships.filter((row) => row.role === "lead").map((row) => row.teamId),
  );
  const writableScopes = new Set<string>([
    scopeKey.ws(),
    scopeKey.user(member.id),
    ...[...teamIds].map((id) => scopeKey.team(id)),
  ]);
  const readableScopes = new Set(writableScopes);
  const isAdmin = member.role === "owner" || member.role === "admin";
  if (isAdmin) {
    const teams = await db
      .query("teams")
      .withIndex("by_ws_key", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    for (const team of teams) readableScopes.add(scopeKey.team(team.id));
  }

  return {
    workspaceId,
    member,
    actor: { kind: "member", id: member.id },
    accessVersion: member.accessVersion,
    readableScopes,
    writableScopes,
    teamIds,
    leadTeamIds,
    isOwner: member.role === "owner",
    isAdmin,
  };
}
