import { newLogicalId, type ScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canWriteProject } from "../lib/policy";
import { loadTeam } from "./teams";
import {
  validateColor,
  validateDate,
  validateDateOrder,
  validateName,
  validateProjectIcon,
} from "./validation";
import {
  findReplay,
  parseContentScope,
  requireLogicalId,
  stripSystem,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

type ProjectState = Doc<"projects">["state"];

/** Every project the caller can read: `ws` and the readable teams (the guarded reader drops the rest). */
export async function listProjects(ctx: ReadCtx, access: Access) {
  const rows = await ctx.db
    .query("projects")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  return rows.map(stripSystem);
}

/** The project of this workspace the caller can read, else `NOT_FOUND`. */
export async function loadProject(
  ctx: ReadCtx,
  access: Access,
  projectId: string,
): Promise<Doc<"projects">> {
  const row = await ctx.db
    .query("projects")
    .withIndex("by_logical_id", (q) => q.eq("id", projectId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Project not found");
  }
  return row;
}

/** An active member of this workspace, else `VALIDATION`. */
async function requireActiveMember(ctx: ReadCtx, access: Access, memberId: string, field: string) {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== access.workspaceId || member.status !== "active") {
    throw appError("VALIDATION", `${field} must be an active member`, { field });
  }
}

export async function createProject(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    scopeKey: string;
    name: string;
    state?: ProjectState;
    icon?: string;
    color?: string;
    leadMemberId?: string;
    startDate?: string;
    targetDate?: string;
  },
): Promise<{ projectId: string }> {
  const scope = parseContentScope(input.scopeKey);
  if (scope.kind === "team") {
    const team = await loadTeam(ctx, access, scope.teamId);
    if (!access.readableScopes.has(`team:${team.id}`)) {
      throw appError("FORBIDDEN", "No read access to this team");
    }
  }
  if (!canWriteProject(access, input.scopeKey)) {
    throw appError("FORBIDDEN", "No permission to write this project");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "project",
    scopeKey: input.scopeKey,
  });
  if (replay !== null) return { projectId: replay.entityId };
  requireLogicalId(input.operationId, "operationId");
  const name = validateName(input.name, "name");
  if (input.icon !== undefined) validateProjectIcon(input.icon);
  if (input.color !== undefined) validateColor(input.color);
  if (input.startDate !== undefined) validateDate(input.startDate, "startDate");
  if (input.targetDate !== undefined) validateDate(input.targetDate, "targetDate");
  validateDateOrder(input.startDate, input.targetDate, "startDate", "targetDate");
  if (input.leadMemberId !== undefined) {
    await requireActiveMember(ctx, access, input.leadMemberId, "leadMemberId");
  }

  const now = Date.now();
  const id = newLogicalId();
  const state = input.state ?? "planned";
  const fields = {
    name,
    state,
    ...(input.icon === undefined ? {} : { icon: input.icon }),
    ...(input.color === undefined ? {} : { color: input.color }),
    ...(input.leadMemberId === undefined ? {} : { leadMemberId: input.leadMemberId }),
    ...(input.startDate === undefined ? {} : { startDate: input.startDate }),
    ...(input.targetDate === undefined ? {} : { targetDate: input.targetDate }),
  };
  const row = {
    id,
    workspaceId: access.workspaceId,
    scopeKey: input.scopeKey,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    ...fields,
  };
  await ctx.db.insert("projects", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: input.scopeKey as ScopeKey,
    rootKind: "project",
    rootId: id,
    rootRev: 1,
    entityKind: "project",
    entityId: id,
    patch: row,
  });
  return { projectId: id };
}

export async function updateProject(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    projectId: string;
    name?: string;
    state?: ProjectState;
    icon?: string;
    color?: string;
    leadMemberId?: string | null;
    startDate?: string | null;
    targetDate?: string | null;
  },
): Promise<null> {
  const project = await loadProject(ctx, access, input.projectId);
  if (!canWriteProject(access, project.scopeKey)) {
    throw appError("FORBIDDEN", "No permission to write this project");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "project",
    rootId: input.projectId,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");

  const set: Partial<Doc<"projects">> = {};
  const patch: Record<string, string | null> = {};
  const change = <
    K extends "name" | "state" | "icon" | "color" | "leadMemberId" | "startDate" | "targetDate",
  >(
    key: K,
    next: string | null | undefined,
  ) => {
    if (next === undefined || next === (project[key] ?? null)) return;
    patch[key] = next;
    (set as Record<string, string | undefined>)[key] = next === null ? undefined : next;
  };
  if (input.name !== undefined) change("name", validateName(input.name, "name"));
  change("state", input.state);
  if (input.icon !== undefined) change("icon", validateProjectIcon(input.icon));
  if (input.color !== undefined) change("color", validateColor(input.color));
  if (input.leadMemberId !== undefined && input.leadMemberId !== null) {
    await requireActiveMember(ctx, access, input.leadMemberId, "leadMemberId");
  }
  change("leadMemberId", input.leadMemberId);
  if (input.startDate != null) validateDate(input.startDate, "startDate");
  if (input.targetDate != null) validateDate(input.targetDate, "targetDate");
  change("startDate", input.startDate);
  change("targetDate", input.targetDate);
  validateDateOrder(
    set.startDate ?? (input.startDate === null ? undefined : project.startDate),
    set.targetDate ?? (input.targetDate === null ? undefined : project.targetDate),
    "startDate",
    "targetDate",
  );
  if (Object.keys(patch).length === 0) return null;

  const rev = project.rev + 1;
  await ctx.db.patch(project._id, { ...set, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: project.scopeKey as ScopeKey,
    rootKind: "project",
    rootId: project.id,
    rootRev: rev,
    entityKind: "project",
    entityId: project.id,
    patch,
  });
  return null;
}
