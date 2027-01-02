import { newLogicalId, scopeKey, type Actor, type OperationSource } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { insertDefaultRules } from "../lib/githubDefaultRules";
import { liveInstallations } from "../lib/githubInstallations";
import { appendOperationWith, type Access, type AppendOperationInput } from "../lib/guard";
import { requireAdmin, requireMemberActor, requireTeamManager } from "./access";
import {
  insertDefaultStatuses,
  mintDefaultStatusIds,
  type OperationStamp,
  type StatusCategory,
} from "./defaultStatuses";
import {
  validateDescription,
  validateName,
  validateTimezone,
  validateUppercaseKey,
} from "./validation";

type TeamRole = Doc<"teamMembers">["role"];

type ReadCtx = { db: GenericDatabaseReader<DataModel> };
type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: {
    db: GenericDatabaseWriter<DataModel>;
    appendOperation: (op: AppendOperationInput) => Promise<unknown>;
    bumpAccessVersion: (memberId: string) => Promise<number>;
  };
};

/**
 * Inserts a team and its lead's `teamMembers` row through `writers.rows`, and their two `create`
 * operations through `writers.ops`. `createWorkspace` passes its raw `ctx.db` as both (the
 * `serverOnly` restriction of the guarded `ctx.db` does not apply there); `createTeam` passes
 * `ctx.db` and `ctx.sys.db`. The key is not checked here: the caller refuses a taken key first.
 * An agent's call sends `stamp` for the delegator and source, and `teamOperationId` to replay by.
 */
export async function createTeamRows(
  writers: {
    rows: GenericDatabaseWriter<DataModel>;
    ops: GenericDatabaseWriter<DataModel>;
  },
  workspaceId: string,
  actor: Actor,
  input: { name: string; key: string; leadMemberId: string },
  stamp: OperationStamp & { teamOperationId?: string } = {},
): Promise<{ teamId: string; statuses: { id: string; category: StatusCategory }[] }> {
  const now = Date.now();
  const teamId = newLogicalId();
  const teamMemberId = newLogicalId();
  const statusIds = mintDefaultStatusIds();

  const team = {
    id: teamId,
    workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    name: input.name,
    key: input.key,
    defaultStatusId: statusIds[0]!,
  };
  await writers.rows.insert("teams", team);
  await appendOperationWith(writers.ops, workspaceId, actor, {
    operationId: stamp.teamOperationId,
    onBehalfOf: stamp.onBehalfOf,
    source: stamp.source,
    kind: "create",
    scopeKey: team.scopeKey,
    rootKind: "team",
    rootId: teamId,
    rootRev: 1,
    entityKind: "team",
    entityId: teamId,
    patch: team,
  });

  const teamMember = {
    id: teamMemberId,
    workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    teamId,
    memberId: input.leadMemberId,
    role: "lead" as const,
  };
  await writers.rows.insert("teamMembers", teamMember);
  await appendOperationWith(writers.ops, workspaceId, actor, {
    onBehalfOf: stamp.onBehalfOf,
    source: stamp.source,
    kind: "create",
    scopeKey: teamMember.scopeKey,
    rootKind: "teamMember",
    rootId: teamMemberId,
    rootRev: 1,
    entityKind: "teamMember",
    entityId: teamMemberId,
    patch: teamMember,
  });

  const statuses = await insertDefaultStatuses(
    writers,
    workspaceId,
    actor,
    teamId,
    statusIds,
    stamp,
  );

  return { teamId, statuses };
}

/** The team of this workspace, else `NOT_FOUND`. */
export async function loadTeam(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
): Promise<Doc<"teams">> {
  const team = await ctx.db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", teamId))
    .first();
  if (team === null || team.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Team not found");
  }
  return team;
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

/** The row of this member in this team, archived or not. */
export function findTeamMember(ctx: ReadCtx, access: Access, teamId: string, memberId: string) {
  return ctx.db
    .query("teamMembers")
    .withIndex("by_ws_team_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", teamId).eq("memberId", memberId),
    )
    .first();
}

async function assertKeyFree(ctx: ReadCtx, access: Access, key: string): Promise<void> {
  const taken = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId).eq("key", key))
    .first();
  if (taken !== null) throw appError("CONFLICT", "Team key is already taken", { field: "key" });
}

/**
 * Raises the member's access version and appends the one `member update` operation that carries
 * it. `member` is the row as read before the bump, so the new `rev` is `member.rev + 1`.
 */
export async function bumpMember(
  ctx: { sys: Pick<WriteCtx["sys"], "appendOperation"> },
  member: Doc<"members">,
  bumpAccessVersion: (memberId: string) => Promise<number>,
): Promise<void> {
  const accessVersion = await bumpAccessVersion(member.id);
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "member",
    rootId: member.id,
    rootRev: member.rev + 1,
    entityKind: "member",
    entityId: member.id,
    patch: { accessVersion },
  });
}

/** Every team of the workspace, with the caller's own membership. */
export async function listTeams(ctx: ReadCtx, access: Access) {
  const teams = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  return teams
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((team) => ({
      teamId: team.id,
      name: team.name,
      key: team.key,
      defaultStatusId: team.defaultStatusId ?? null,
      timezone: team.timezone ?? null,
      isMember: access.teamIds.has(team.id),
      myRole: access.leadTeamIds.has(team.id)
        ? ("lead" as const)
        : access.teamIds.has(team.id)
          ? ("member" as const)
          : null,
    }));
}

/** Admin only. The creator becomes the lead. With GitHub connected, the team starts with its rules. */
export async function createTeam(
  ctx: WriteCtx,
  access: Access,
  input: { name: string; key: string },
): Promise<{ teamId: string }> {
  requireMemberActor(access);
  requireAdmin(access);
  const { teamId } = await addTeam(ctx, access, input, {
    rows: ctx.db,
    bumpAccessVersion: ctx.sys.bumpAccessVersion,
  });
  return { teamId };
}

/**
 * The new team led by the caller's member, its default statuses and rules and the audit event, for
 * `createTeam` and `teams.create`. Checks no role: callers do. `writers.rows` takes the rows: a
 * guarded `ctx.db` for a member, the narrow `ctx.sys.newAgentTeam` writer for an agent.
 */
export async function addTeam(
  ctx: { db: ReadCtx["db"]; sys: Pick<WriteCtx["sys"], "db" | "appendOperation"> },
  access: Access,
  input: { name: string; key: string },
  writers: {
    rows: GenericDatabaseWriter<DataModel>;
    bumpAccessVersion: (memberId: string) => Promise<number>;
    stamp?: { teamOperationId: string; onBehalfOf?: Actor; source?: OperationSource };
  },
): Promise<{ teamId: string; name: string; key: string }> {
  const name = validateName(input.name, "name");
  const key = validateUppercaseKey(input.key, "key");
  await assertKeyFree(ctx, access, key);
  const { teamId, statuses } = await createTeamRows(
    { rows: writers.rows, ops: ctx.sys.db },
    access.workspaceId,
    access.actor,
    { name, key, leadMemberId: access.member.id },
    writers.stamp,
  );
  if ((await liveInstallations(ctx.db, access.workspaceId)).length > 0) {
    await insertDefaultRules(writers.rows, {
      workspaceId: access.workspaceId,
      teamId,
      actor: access.actor,
      statuses,
    });
  }
  await bumpMember(ctx, access.member, writers.bumpAccessVersion);
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "team.created",
    ...auditActorOf(access),
    target: { kind: "team", id: teamId },
    outcome: "success",
    metadata: { teamId, scopeKeys: ["ws"] },
  });
  return { teamId, name, key };
}

/** Lead or admin. Nothing changed writes nothing. */
export async function updateTeam(
  ctx: WriteCtx,
  access: Access,
  input: {
    teamId: string;
    name?: string;
    key?: string;
    description?: string;
    timezone?: string | null;
  },
): Promise<null> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  requireTeamManager(access, team.id);
  const patch: {
    name?: string;
    key?: string;
    description?: string | null;
    timezone?: string | null;
  } = {};
  if (input.name !== undefined) {
    const name = validateName(input.name, "name");
    if (name !== team.name) patch.name = name;
  }
  if (input.key !== undefined) {
    const key = validateUppercaseKey(input.key, "key");
    if (key !== team.key) {
      await assertKeyFree(ctx, access, key);
      patch.key = key;
    }
  }
  if (input.description !== undefined) {
    // `null` clears it; it reaches clients as an explicit `null`.
    const description = validateDescription(input.description);
    if (description !== (team.description ?? null)) patch.description = description;
  }
  if (input.timezone !== undefined) {
    // `null` clears it: the team then follows the workspace's zone (its sprints end there).
    const timezone = input.timezone === null ? null : validateTimezone(input.timezone);
    if (timezone !== (team.timezone ?? null)) patch.timezone = timezone;
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = team.rev + 1;
  await ctx.db.patch(team._id, {
    ...patch,
    // A `null` description or time zone removes the stored field (patching with `undefined` unsets it).
    ...(patch.description === null ? { description: undefined } : {}),
    ...(patch.timezone === null ? { timezone: undefined } : {}),
    rev,
    updatedAt: Date.now(),
  } as Parameters<typeof ctx.db.patch<"teams">>[1]);
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "team",
    rootId: team.id,
    rootRev: rev,
    entityKind: "team",
    entityId: team.id,
    patch,
  });
  return null;
}

/**
 * The live roster of a team, for any active member of the workspace: the roster is not the team's
 * work (it lives in `ws`, as the replica holds it). A suspended member still shows, with their
 * status; a removed member's row is archived and never listed. The member's email never leaves.
 */
export async function listTeamMembers(ctx: ReadCtx, access: Access, input: { teamId: string }) {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  const rows = (
    await ctx.db
      .query("teamMembers")
      .withIndex("by_ws_team_member", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("teamId", team.id),
      )
      .collect()
  ).filter((row) => row.archivedAt === undefined);
  const result: {
    memberId: string;
    displayName: string;
    role: TeamRole;
    status: "active" | "suspended";
  }[] = [];
  for (const row of rows) {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", row.memberId))
      .first();
    if (member === null || member.status === "removed") continue;
    result.push({
      memberId: member.id,
      displayName: member.displayName,
      role: row.role,
      status: member.status,
    });
  }
  return result.sort(
    (a, b) => a.displayName.localeCompare(b.displayName) || a.memberId.localeCompare(b.memberId),
  );
}

/**
 * Inserts the `teamMembers` row for a member, or revives their archived one, and appends its one
 * operation. `existing` is the row as read (archived or not found); it does not bump the member's
 * access version: the caller does that with `bumpMember`.
 */
export async function writeTeamMember(
  ctx: WriteCtx,
  access: Access,
  teamId: string,
  memberId: string,
  existing: Doc<"teamMembers"> | null,
  role: TeamRole,
): Promise<void> {
  const now = Date.now();
  if (existing === null) {
    const id = newLogicalId();
    const row = {
      id,
      workspaceId: access.workspaceId,
      scopeKey: scopeKey.ws(),
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: access.actor,
      teamId,
      memberId,
      role,
    };
    await ctx.db.insert("teamMembers", row);
    await ctx.sys.appendOperation({
      kind: "create",
      scopeKey: row.scopeKey,
      rootKind: "teamMember",
      rootId: id,
      rootRev: 1,
      entityKind: "teamMember",
      entityId: id,
      patch: row,
    });
  } else {
    const rev = existing.rev + 1;
    await ctx.db.patch(existing._id, { archivedAt: undefined, role, rev, updatedAt: now });
    await ctx.sys.appendOperation({
      kind: "update",
      scopeKey: scopeKey.ws(),
      rootKind: "teamMember",
      rootId: existing.id,
      rootRev: rev,
      entityKind: "teamMember",
      entityId: existing.id,
      patch: { archivedAt: null, role },
    });
  }
}

/** Lead or admin. An archived row is revived rather than inserted again. */
export async function addTeamMember(
  ctx: WriteCtx,
  access: Access,
  input: { teamId: string; memberId: string; role?: TeamRole },
): Promise<null> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  const target = await loadLiveMember(ctx, access, input.memberId);
  requireTeamManager(access, team.id);
  if (target.status === "suspended") throw appError("FORBIDDEN", "The member is suspended");
  const existing = await findTeamMember(ctx, access, team.id, target.id);
  if (existing !== null && existing.archivedAt === undefined) {
    throw appError("ALREADY_MEMBER", "The member is already in this team");
  }
  const role = input.role ?? "member";
  await writeTeamMember(ctx, access, team.id, target.id, existing, role);
  await bumpMember(ctx, target, ctx.sys.bumpAccessVersion);
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "team.member_added",
    ...auditActorOf(access),
    target: { kind: "team", id: team.id },
    outcome: "success",
    metadata: {
      teamId: team.id,
      memberId: target.id,
      teamRoleAfter: role,
    },
  });
  return null;
}

/** Lead, admin, or the member themselves. Archives the row. */
export async function removeTeamMember(
  ctx: WriteCtx,
  access: Access,
  input: { teamId: string; memberId: string },
): Promise<null> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  const target = await loadLiveMember(ctx, access, input.memberId);
  const row = await findTeamMember(ctx, access, team.id, target.id);
  if (row === null || row.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "The member is not in this team");
  }
  if (target.id !== access.member.id) requireTeamManager(access, team.id);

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
  await bumpMember(ctx, target, ctx.sys.bumpAccessVersion);
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "team.member_removed",
    ...auditActorOf(access),
    target: { kind: "team", id: team.id },
    outcome: "success",
    metadata: { teamId: team.id, memberId: target.id, teamRoleBefore: row.role },
  });
  return null;
}

/** Lead or admin. The current role is a no-op. */
export async function setTeamMemberRole(
  ctx: WriteCtx,
  access: Access,
  input: { teamId: string; memberId: string; role: TeamRole },
): Promise<null> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  const target = await loadLiveMember(ctx, access, input.memberId);
  const row = await findTeamMember(ctx, access, team.id, target.id);
  if (row === null || row.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "The member is not in this team");
  }
  requireTeamManager(access, team.id);
  if (row.role === input.role) return null;

  const rev = row.rev + 1;
  await ctx.db.patch(row._id, { role: input.role, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "teamMember",
    rootId: row.id,
    rootRev: rev,
    entityKind: "teamMember",
    entityId: row.id,
    patch: { role: input.role },
  });
  await bumpMember(ctx, target, ctx.sys.bumpAccessVersion);
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "team.member_role_changed",
    ...auditActorOf(access),
    target: { kind: "team", id: team.id },
    outcome: "success",
    metadata: {
      teamId: team.id,
      memberId: target.id,
      teamRoleBefore: row.role,
      teamRoleAfter: input.role,
    },
  });
  return null;
}
