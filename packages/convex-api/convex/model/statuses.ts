import { newLogicalId, scopeKey, type ScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import type { StatusCategory } from "./defaultStatuses";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canRead, canWriteStatus } from "../lib/policy";
import { requireMemberActor } from "./access";
import { loadTeam } from "./teams";
import { validateName } from "./validation";
import {
  assertNameFree,
  findReplay,
  requireLogicalId,
  stripSystem,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

async function teamStatuses(ctx: ReadCtx, access: Access, teamId: string) {
  return await ctx.db
    .query("statuses")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", teamId))
    .collect();
}

/** The status of this workspace the caller can read, else `NOT_FOUND`. */
export async function loadStatus(
  ctx: ReadCtx,
  access: Access,
  statusId: string,
): Promise<Doc<"statuses">> {
  const row = await ctx.db
    .query("statuses")
    .withIndex("by_logical_id", (q) => q.eq("id", statusId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Status not found");
  }
  return row;
}

/** Readers of the team only: the guarded reader would return `[]` silently, so this refuses. */
export async function listStatuses(ctx: ReadCtx, access: Access, input: { teamId: string }) {
  const team = await loadTeam(ctx, access, input.teamId);
  if (!canRead(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No read access to this team");
  }
  return (await teamStatuses(ctx, access, team.id)).map(stripSystem);
}

export async function createStatus(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; teamId: string; name: string; category: StatusCategory },
): Promise<{ statusId: string }> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  if (!canWriteStatus(access, team.id)) throw appError("FORBIDDEN", "Team lead role required");
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "status",
    scopeKey: scopeKey.team(team.id),
  });
  if (replay !== null) return { statusId: replay.entityId };
  requireLogicalId(input.operationId, "operationId");
  const name = validateName(input.name, "name");
  const existing = await teamStatuses(ctx, access, team.id);
  assertNameFree(
    existing.map((row) => row.name),
    name,
  );

  const position = existing.length === 0 ? 0 : Math.max(...existing.map((r) => r.position)) + 1;
  const now = Date.now();
  const id = newLogicalId();
  const row = {
    id,
    workspaceId: access.workspaceId,
    scopeKey: scopeKey.team(team.id),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    teamId: team.id,
    name,
    category: input.category,
    position,
  };
  await ctx.db.insert("statuses", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: row.scopeKey,
    rootKind: "status",
    rootId: id,
    rootRev: 1,
    entityKind: "status",
    entityId: id,
    patch: row,
  });
  return { statusId: id };
}

export async function updateStatus(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; statusId: string; name?: string; position?: number },
): Promise<null> {
  requireMemberActor(access);
  const status = await loadStatus(ctx, access, input.statusId);
  if (!canWriteStatus(access, status.teamId)) {
    throw appError("FORBIDDEN", "Team lead role required");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "status",
    rootId: input.statusId,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  const patch: { name?: string; position?: number } = {};
  if (input.name !== undefined) {
    const name = validateName(input.name, "name");
    if (name !== status.name) {
      const siblings = await teamStatuses(ctx, access, status.teamId);
      assertNameFree(
        siblings.filter((row) => row.id !== status.id).map((row) => row.name),
        name,
      );
      patch.name = name;
    }
  }
  if (input.position !== undefined) {
    if (!Number.isFinite(input.position)) {
      throw appError("VALIDATION", "position must be a finite number", { field: "position" });
    }
    if (input.position !== status.position) patch.position = input.position;
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = status.rev + 1;
  await ctx.db.patch(status._id, { ...patch, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: status.scopeKey as ScopeKey,
    rootKind: "status",
    rootId: status.id,
    rootRev: rev,
    entityKind: "status",
    entityId: status.id,
    patch,
  });
  return null;
}
