import { isUsername, normalizeUsername, USERNAME_MAX } from "@rumik/domain/people";
import { scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { hasDeletionRecord } from "../lib/accountState";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import type { Access, AppendOperationInput } from "../lib/guard";
import { requireTrialMemberQuota } from "../lib/trialQuotas";
import { memberByUsername } from "../lib/usernames";
import { assertKeepsAnOwner, requireAdmin, requireMemberActor, requireOwner } from "./access";

type Role = Doc<"members">["role"];

type ReadCtx = { db: GenericDatabaseReader<DataModel> };
type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: {
    db: GenericDatabaseWriter<DataModel>;
    appendOperation: (op: AppendOperationInput) => Promise<unknown>;
    bumpAccessVersion: (memberId: string) => Promise<number>;
    revokeAgentKeysOfMember: (memberId: string) => Promise<number>;
    revokeInvitationsOfMember: (memberId: string, options?: { role?: "admin" }) => Promise<number>;
    setOwnUsername: (username: string) => Promise<number>;
  };
};

/** Members of this workspace that are not removed, by display name then id. `email` is admin-only. */
export async function listMembers(ctx: ReadCtx, access: Access) {
  requireMemberActor(access);
  const rows: Doc<"members">[] = [];
  for (const status of ["active", "suspended"] as const) {
    rows.push(
      ...(await ctx.db
        .query("members")
        .withIndex("by_ws_status", (q) =>
          q.eq("workspaceId", access.workspaceId).eq("status", status),
        )
        .collect()),
    );
  }
  return rows
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id))
    .map((row) => ({
      memberId: row.id,
      displayName: row.displayName,
      username: row.username ?? null,
      email: access.isAdmin ? row.email : null,
      role: row.role,
      status: row.status,
    }));
}

/** The member of this workspace that is not removed, else `NOT_FOUND`. */
async function loadLiveMember(ctx: ReadCtx, access: Access, memberId: string) {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== access.workspaceId || member.status === "removed") {
    throw appError("NOT_FOUND", "Member not found");
  }
  return member;
}

/** Admin only, and only an owner may act on an owner. */
function requireMayActOn(access: Access, target: Doc<"members">): void {
  requireAdmin(access);
  if (target.role === "owner") requireOwner(access);
}

/**
 * Patches the member without touching `rev`, raises the access version (which raises `rev` once),
 * and appends the one `member update` operation. The patch never carries `email` or `userId`: the
 * feed reaches every reader of `ws`.
 */
async function changeMember(
  ctx: WriteCtx,
  target: Doc<"members">,
  patch: { role: Role } | { status: Doc<"members">["status"] },
): Promise<void> {
  await ctx.db.patch(target._id, { ...patch, updatedAt: Date.now() });
  const accessVersion = await ctx.sys.bumpAccessVersion(target.id);
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "member",
    rootId: target.id,
    rootRev: target.rev + 1,
    entityKind: "member",
    entityId: target.id,
    patch: { ...patch, accessVersion },
  });
}

/** Owner only. A change to the current role is a no-op. */
export async function updateMemberRole(
  ctx: WriteCtx,
  access: Access,
  input: { memberId: string; role: Role },
): Promise<null> {
  requireMemberActor(access);
  const target = await loadLiveMember(ctx, access, input.memberId);
  requireOwner(access);
  if (target.role === input.role) return null;
  // Keep this refusal: docs/features/data-export-and-deletion.md
  if (input.role === "owner" && (await hasDeletionRecord(ctx.sys.db, target.userId))) {
    throw appError("CONFLICT", "This account is being deleted and cannot own a workspace");
  }
  if (input.role !== "owner") {
    await assertKeepsAnOwner(ctx, access.workspaceId, target.id, "demote");
  }
  await changeMember(ctx, target, { role: input.role });
  if (input.role === "member") {
    await ctx.sys.revokeInvitationsOfMember(target.id);
  } else if (target.role === "owner" && input.role === "admin") {
    await ctx.sys.revokeInvitationsOfMember(target.id, { role: "admin" });
  }
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "member.role_changed",
    ...auditActorOf(access),
    target: { kind: "member", id: target.id },
    outcome: "success",
    metadata: { memberId: target.id, roleBefore: target.role, roleAfter: input.role },
  });
  return null;
}

export async function suspendMember(
  ctx: WriteCtx,
  access: Access,
  input: { memberId: string },
): Promise<null> {
  requireMemberActor(access);
  const target = await loadLiveMember(ctx, access, input.memberId);
  requireMayActOn(access, target);
  if (target.status === "suspended") return null;
  await assertKeepsAnOwner(ctx, access.workspaceId, target.id, "suspend");
  await changeMember(ctx, target, { status: "suspended" });
  // The incident switch: reactivating the member never brings these keys or invitations back.
  await ctx.sys.revokeAgentKeysOfMember(target.id);
  await ctx.sys.revokeInvitationsOfMember(target.id);
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "member.suspended",
    ...auditActorOf(access),
    target: { kind: "member", id: target.id },
    outcome: "success",
    metadata: { memberId: target.id, roleBefore: target.role },
  });
  return null;
}

export async function reactivateMember(
  ctx: WriteCtx,
  access: Access,
  input: { memberId: string },
): Promise<null> {
  requireMemberActor(access);
  const target = await loadLiveMember(ctx, access, input.memberId);
  requireMayActOn(access, target);
  if (target.status === "active") return null;
  // Reactivating re-adds an active seat: without this check, suspending and reactivating members
  // would let a trial workspace grow past its member cap.
  await requireTrialMemberQuota(ctx.db, ctx.sys.db, access.workspaceId);
  await changeMember(ctx, target, { status: "active" });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "member.reactivated",
    ...auditActorOf(access),
    target: { kind: "member", id: target.id },
    outcome: "success",
    metadata: { memberId: target.id, roleBefore: target.role },
  });
  return null;
}

/** Marks the member `removed` and archives each of their live `teamMembers` rows. */
export async function removeMember(
  ctx: WriteCtx,
  access: Access,
  input: { memberId: string },
): Promise<null> {
  requireMemberActor(access);
  const target = await loadLiveMember(ctx, access, input.memberId);
  requireMayActOn(access, target);
  await assertKeepsAnOwner(ctx, access.workspaceId, target.id, "remove");
  if (target.role === "owner") {
    throw appError("CONFLICT", "Change this owner's role first, then remove them.", {
      reason: "demoteFirst",
    });
  }
  await changeMember(ctx, target, { status: "removed" });
  await ctx.sys.revokeAgentKeysOfMember(target.id);
  await ctx.sys.revokeInvitationsOfMember(target.id);

  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("memberId", target.id),
    )
    .collect();
  let archivedTeams = 0;
  for (const row of rows) {
    if (row.archivedAt !== undefined) continue;
    const now = Date.now();
    const rev = row.rev + 1;
    await ctx.db.patch(row._id, { archivedAt: now, rev, updatedAt: now });
    await ctx.sys.appendOperation({
      kind: "archive",
      scopeKey: scopeKey.ws(),
      rootKind: "teamMember",
      rootId: row.id,
      rootRev: rev,
      entityKind: "teamMember",
      entityId: row.id,
      patch: { archivedAt: now },
    });
    archivedTeams += 1;
  }
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "member.removed",
    ...auditActorOf(access),
    target: { kind: "member", id: target.id },
    outcome: "success",
    metadata: { memberId: target.id, roleBefore: target.role, count: archivedTeams },
  });
  return null;
}

export async function setMyUsername(
  ctx: WriteCtx,
  access: Access,
  input: { username: string },
): Promise<null> {
  requireMemberActor(access);
  const username = normalizeUsername(input.username);
  if (!isUsername(username)) {
    throw appError(
      "VALIDATION",
      `Use 1 to ${USERNAME_MAX} letters a-z, numbers, dots, dashes or underscores, starting and ending with a letter or number.`,
      { field: "username" },
    );
  }
  const { member } = access;
  if (member.username === username) return null;
  if ((await memberByUsername(ctx.db, access.workspaceId, username)) !== null) {
    throw appError("CONFLICT", "Username is already taken", { field: "username" });
  }
  const rev = await ctx.sys.setOwnUsername(username);
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "member",
    rootId: member.id,
    rootRev: rev,
    entityKind: "member",
    entityId: member.id,
    patch: { username },
  });
  return null;
}
