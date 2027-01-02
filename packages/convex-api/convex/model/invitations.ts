import { newLogicalId, scopeKey, type Actor } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { appendOperationWith, type Access } from "../lib/guard";
import type { VerifiedIdentity } from "../lib/identity";
import { toLogicalRow } from "../lib/rootKinds";
import { rateLimit } from "../lib/rateLimits";
import { requireTrialMemberQuota } from "../lib/trialQuotas";
import { hashToken, newInviteToken } from "../lib/tokens";
import { freeUsername } from "../lib/usernames";
import { requireAdmin, requireMemberActor, requireOwner } from "./access";
import { isWorkspaceActive } from "../lib/workspaceState";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Active (pending and not expired) invitations one workspace may hold at once. */
export const MAX_PENDING_INVITATIONS = 100;
const MAX_TEAMS = 20;
const MAX_DISPLAY_NAME = 80;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type ReadCtx = {
  db: GenericDatabaseReader<DataModel>;
  sys: { db: GenericDatabaseReader<DataModel> };
};
type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: { db: GenericDatabaseWriter<DataModel> };
};

const pending = (row: Doc<"invitations">) =>
  row.acceptedAt === undefined && row.revokedAt === undefined;

function loadTeamById(db: GenericDatabaseReader<DataModel>, teamId: string) {
  return db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", teamId))
    .first();
}

/** Admin only; an `admin` invitation needs an owner. Returns the token once; only its hash is stored. */
export async function createInvitation(
  ctx: WriteCtx,
  access: Access,
  input: { email: string; role: "admin" | "member"; teamIds: string[]; mailsInvitee: boolean },
): Promise<{ invitationId: string; token: string }> {
  requireMemberActor(access);
  requireAdmin(access);
  if (input.role === "admin") requireOwner(access);
  const email = input.email.trim().toLowerCase();
  const teamIds = [...new Set(input.teamIds)];
  if (teamIds.length > MAX_TEAMS) {
    throw appError("VALIDATION", `an invitation names at most ${MAX_TEAMS} teams`, {
      field: "teamIds",
    });
  }
  for (const teamId of teamIds) {
    const team = await loadTeamById(ctx.db, teamId);
    if (team === null || team.workspaceId !== access.workspaceId || team.archivedAt !== undefined) {
      throw appError("NOT_FOUND", "Team not found");
    }
  }

  if (!EMAIL.test(email)) throw appError("VALIDATION", "email is not valid", { field: "email" });

  // The member-by-email lookup has no index: a workspace has few members.
  for (const status of ["active", "suspended"] as const) {
    const members = await ctx.db
      .query("members")
      .withIndex("by_ws_status", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("status", status),
      )
      .collect();
    if (members.some((member) => member.email.toLowerCase() === email)) {
      throw appError("ALREADY_MEMBER", "That email already belongs to a member");
    }
  }

  const now = Date.now();
  // A re-invite replaces the earlier one, so it does not count against the cap.
  const open = (
    await ctx.sys.db
      .query("invitations")
      .withIndex("by_ws_email", (q) => q.eq("workspaceId", access.workspaceId))
      .collect()
  ).filter((row) => pending(row) && row.expiresAt >= now && row.email !== email);
  if (open.length >= MAX_PENDING_INVITATIONS) {
    throw appError(
      "CONFLICT",
      `A workspace holds at most ${MAX_PENDING_INVITATIONS} pending invitations; revoke some first`,
    );
  }
  // Last, so a call refused above never spends a token. The mutation rolls the debit back if a
  // later write throws.
  // `rateLimits` is server only, so the buckets are written through `ctx.sys.db`.
  const buckets = [{ name: "invitationCreates", key: access.workspaceId } as const];
  const userBucket = { name: "invitationCreatesByUser", key: access.member.userId } as const;
  for (const { name, key } of input.mailsInvitee ? [...buckets, userBucket] : buckets) {
    const limit = await rateLimit(ctx.sys, { name, key, throws: false });
    if (!limit.ok) {
      throw appError("RATE_LIMITED", "Too many invitations in a short time; try again later", {
        retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
      });
    }
  }

  const earlier = await ctx.sys.db
    .query("invitations")
    .withIndex("by_ws_email", (q) => q.eq("workspaceId", access.workspaceId).eq("email", email))
    .collect();
  for (const row of earlier) {
    if (pending(row)) await ctx.sys.db.patch(row._id, { revokedAt: now });
  }

  // After the re-invite revoke above (a thrown error rolls the transaction back), so replacing
  // a pending invitation for the same email never counts that email twice.
  await requireTrialMemberQuota(ctx.db, ctx.sys.db, access.workspaceId, {
    countPendingInvitations: true,
  });

  const token = newInviteToken();
  const id = newLogicalId();
  await ctx.sys.db.insert("invitations", {
    id,
    workspaceId: access.workspaceId,
    email,
    role: input.role,
    teamIds,
    tokenHash: await hashToken(token),
    invitedBy: access.member.id,
    expiresAt: now + INVITATION_TTL_MS,
    createdAt: now,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "invitation.created",
    ...auditActorOf(access),
    target: { kind: "invitation", id },
    outcome: "success",
    metadata: { invitationId: id, teamIds, roleAfter: input.role },
  });
  return { invitationId: id, token };
}

// Never make this throw: docs/features/auth.md
export async function takeRecipientMail(
  ctx: WriteCtx,
  access: Access,
  email: string,
): Promise<boolean> {
  requireMemberActor(access);
  const limit = await rateLimit(ctx.sys, {
    name: "invitationMailsByRecipient",
    key: await hashToken(email),
    throws: false,
  });
  return limit.ok;
}

/** Admin only. Pending means not accepted and not revoked, so an expired one is listed. */
export async function listInvitations(ctx: ReadCtx, access: Access) {
  requireMemberActor(access);
  requireAdmin(access);
  // Pending only: accepted and revoked invitations accumulate forever. Expired ones stay listed.
  const rows = await ctx.sys.db
    .query("invitations")
    .withIndex("by_ws_accepted_revoked", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined),
    )
    .collect();
  const now = Date.now();
  const loaded = new Map<string, Doc<"teams"> | null>();
  const result = [];
  for (const row of rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
    const teams: { teamId: string; name: string; archived: boolean }[] = [];
    for (const teamId of row.teamIds) {
      let team = loaded.get(teamId);
      if (team === undefined) {
        team = await loadTeamById(ctx.db, teamId);
        loaded.set(teamId, team);
      }
      if (team === null) continue;
      teams.push({ teamId, name: team.name, archived: team.archivedAt !== undefined });
    }
    result.push({
      invitationId: row.id,
      email: row.email,
      role: row.role,
      teamIds: row.teamIds,
      teams,
      expiresAt: row.expiresAt,
      expired: row.expiresAt < now,
      invitedBy: row.invitedBy,
    });
  }
  return result;
}

/** Admin only. An unknown or foreign id is `NOT_FOUND`, an accepted one `CONFLICT`, a revoked one a no-op. */
export async function revokeInvitation(
  ctx: WriteCtx,
  access: Access,
  input: { invitationId: string },
): Promise<null> {
  requireMemberActor(access);
  const row = await ctx.sys.db
    .query("invitations")
    .withIndex("by_logical_id", (q) => q.eq("id", input.invitationId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Invitation not found");
  }
  requireAdmin(access);
  if (row.acceptedAt !== undefined) throw appError("CONFLICT", "Invitation was already accepted");
  if (row.revokedAt !== undefined) return null;
  await ctx.sys.db.patch(row._id, { revokedAt: Date.now() });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "invitation.revoked",
    ...auditActorOf(access),
    target: { kind: "invitation", id: row.id },
    outcome: "success",
    metadata: { invitationId: row.id, teamIds: row.teamIds, roleBefore: row.role },
  });
  return null;
}

/** `a***@example.com`; a one-character local part keeps that character. */
function emailHint(email: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

async function findByToken(db: GenericDatabaseReader<DataModel>, token: string) {
  const tokenHash = await hashToken(token);
  return await db
    .query("invitations")
    .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
    .first();
}

/**
 * Runs for a caller who is not a member yet, through the raw reader: the holder of the token sees
 * the workspace name, the role, the inviter's display name, an email hint, the expired flag and
 * the names of the live invited teams in this workspace. An unknown, revoked or accepted token is
 * `null`.
 */
export async function previewInvitation(
  ctx: { db: GenericDatabaseReader<DataModel> },
  input: { token: string },
) {
  const invitation = await findByToken(ctx.db, input.token);
  if (invitation === null || !pending(invitation)) return null;
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", invitation.workspaceId))
    .first();
  const inviter = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", invitation.invitedBy))
    .first();
  if (!isWorkspaceActive(workspace)) return null;
  const teamNames: string[] = [];
  for (const teamId of invitation.teamIds) {
    const team = await loadTeamById(ctx.db, teamId);
    if (
      team !== null &&
      team.workspaceId === invitation.workspaceId &&
      team.archivedAt === undefined
    ) {
      teamNames.push(team.name);
    }
  }
  return {
    workspaceName: workspace.name,
    role: invitation.role,
    invitedByName: inviter?.displayName ?? "",
    emailHint: emailHint(invitation.email),
    expired: invitation.expiresAt < Date.now(),
    teamNames,
  };
}

function displayNameFor(identity: VerifiedIdentity, email: string): string {
  const name = identity.name?.trim() ?? "";
  return (name === "" ? (email.split("@")[0] ?? email) : name).slice(0, MAX_DISPLAY_NAME);
}

/**
 * Runs before the caller is a member, so `ctx.db` is the raw writer and every table is read and
 * written through it. Checks in order: unknown, revoked or accepted token (`NOT_FOUND`), expired
 * and email mismatch (`FORBIDDEN`), an active member row (`ALREADY_MEMBER`, nothing written), a
 * suspended one (`MEMBER_REVOKED`). A `removed` row never blocks: a new member row is inserted.
 */
export async function acceptInvitation(
  ctx: { db: GenericDatabaseWriter<DataModel> },
  identity: VerifiedIdentity,
  input: { token: string },
): Promise<{ workspaceId: string; slug: string }> {
  const invitation = await findByToken(ctx.db, input.token);
  if (invitation === null || !pending(invitation)) {
    throw appError("NOT_FOUND", "Invitation not found");
  }
  const now = Date.now();
  if (invitation.expiresAt < now) throw appError("FORBIDDEN", "Invitation expired");
  if (identity.email.toLowerCase() !== invitation.email.toLowerCase()) {
    throw appError("FORBIDDEN", "This invitation was issued to another email");
  }

  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", invitation.workspaceId))
    .first();
  if (!isWorkspaceActive(workspace)) throw appError("NOT_FOUND", "Workspace not found");

  // A row of this user, or of this email under another sign-in: neither may get a second member row.
  const existing: Doc<"members">[] = [];
  for (const status of ["active", "suspended"] as const) {
    const rows = await ctx.db
      .query("members")
      .withIndex("by_ws_status", (q) =>
        q.eq("workspaceId", invitation.workspaceId).eq("status", status),
      )
      .collect();
    existing.push(
      ...rows.filter(
        (member) =>
          member.userId === identity.tokenIdentifier ||
          member.email.toLowerCase() === invitation.email.toLowerCase(),
      ),
    );
  }
  if (existing.some((member) => member.status === "active")) {
    throw appError("ALREADY_MEMBER", "You are already a member of this workspace");
  }
  if (existing.length > 0) throw appError("MEMBER_REVOKED", "Membership is suspended");

  await requireTrialMemberQuota(ctx.db, ctx.db, invitation.workspaceId);

  const memberId = newLogicalId();
  const actor: Actor = { kind: "member", id: memberId };
  const displayName = displayNameFor(identity, invitation.email);
  const member = {
    id: memberId,
    workspaceId: invitation.workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    userId: identity.tokenIdentifier,
    email: invitation.email,
    role: invitation.role,
    status: "active" as const,
    accessVersion: 1,
    displayName,
    username: await freeUsername(ctx.db, invitation.workspaceId, displayName),
  };
  await ctx.db.insert("members", member);
  await appendOperationWith(ctx.db, invitation.workspaceId, actor, {
    kind: "create",
    scopeKey: scopeKey.ws(),
    rootKind: "member",
    rootId: memberId,
    rootRev: 1,
    entityKind: "member",
    entityId: memberId,
    // Member privacy: the feed reaches every reader of `ws`, so `email` and `userId` stay out.
    patch: toLogicalRow("members", member),
  });

  const joinedTeamIds: string[] = [];
  for (const teamId of invitation.teamIds) {
    const team = await loadTeamById(ctx.db, teamId);
    if (team === null || team.workspaceId !== invitation.workspaceId) continue;
    if (team.archivedAt !== undefined) continue;
    joinedTeamIds.push(teamId);
    const id = newLogicalId();
    const row = {
      id,
      workspaceId: invitation.workspaceId,
      scopeKey: scopeKey.ws(),
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      teamId,
      memberId,
      role: "member" as const,
    };
    await ctx.db.insert("teamMembers", row);
    await appendOperationWith(ctx.db, invitation.workspaceId, actor, {
      kind: "create",
      scopeKey: row.scopeKey,
      rootKind: "teamMember",
      rootId: id,
      rootRev: 1,
      entityKind: "teamMember",
      entityId: id,
      patch: row,
    });
  }

  await ctx.db.patch(invitation._id, { acceptedAt: now });
  await writeAuditEvent(ctx.db, {
    workspaceId: invitation.workspaceId,
    action: "invitation.accepted",
    actor,
    target: { kind: "invitation", id: invitation.id },
    outcome: "success",
    metadata: {
      invitationId: invitation.id,
      memberId,
      teamIds: joinedTeamIds,
      roleAfter: invitation.role,
    },
  });
  return { workspaceId: workspace.id, slug: workspace.slug };
}
