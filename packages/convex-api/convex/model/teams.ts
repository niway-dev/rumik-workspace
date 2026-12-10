import { newLogicalId, scopeKey, type Actor } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appendOperationWith } from "../lib/guard";

/**
 * Inserts a team and its lead's `teamMembers` row through `writers.rows`, and their two `create`
 * operations through `writers.ops`. `createWorkspace` passes its raw `ctx.db` as both (the
 * `serverOnly` restriction of the guarded `ctx.db` does not apply there); `createTeam` passes
 * `ctx.db` and `ctx.sys.db`. The key is not checked here: the caller refuses a taken key first.
 */
export async function createTeamRows(
  writers: {
    rows: GenericDatabaseWriter<DataModel>;
    ops: GenericDatabaseWriter<DataModel>;
  },
  workspaceId: string,
  actor: Actor,
  input: { name: string; key: string; leadMemberId: string },
): Promise<{ teamId: string }> {
  const now = Date.now();
  const teamId = newLogicalId();
  const teamMemberId = newLogicalId();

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
  };
  await writers.rows.insert("teams", team);
  await appendOperationWith(writers.ops, workspaceId, actor, {
    kind: "create",
    scopeKey: team.scopeKey,
    rootKind: "team",
    rootId: teamId,
    rootRev: 1,
    entityKind: "team",
    entityId: teamId,
    patch: { name: team.name, key: team.key },
  });

  const teamMember = {
    id: teamMemberId,
    workspaceId,
    scopeKey: scopeKey.team(teamId),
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
    kind: "create",
    scopeKey: teamMember.scopeKey,
    rootKind: "teamMember",
    rootId: teamMemberId,
    rootRev: 1,
    entityKind: "teamMember",
    entityId: teamMemberId,
    patch: { teamId, memberId: teamMember.memberId, role: teamMember.role },
  });

  return { teamId };
}
