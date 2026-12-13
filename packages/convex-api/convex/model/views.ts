import { parseScopeKey, ScopeKeyError, scopeKey } from "@rumik/domain/scope";
import {
  collectFilterIds,
  parseViewFilters,
  viewDisplaySchema,
  type ViewDisplay,
  type ViewFiltersV1,
} from "@rumik/domain/views";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canRead, canWrite } from "../lib/policy";
import { toLogicalRow } from "../lib/rootKinds";
import { requireMemberActor } from "./access";
import { loadTeam } from "./teams";
import { validateName } from "./validation";
import { findReplay, requireLogicalId, stripSystem, type ReadCtx, type WriteCtx } from "./shared";

type View = Doc<"views">;

/** Every unarchived view of a team scope, for a reader of that team (an admin reads any team). */
export async function listTeamViews(ctx: ReadCtx, access: Access, teamId: string) {
  // One answer for an unknown team and an unreadable one, so it does not reveal that views exist.
  const team = await loadTeam(ctx, access, teamId);
  if (!canRead(access, scopeKey.team(team.id))) throw appError("NOT_FOUND", "Team not found");
  const rows = await ctx.db
    .query("views")
    .withIndex("by_ws_scope", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("scopeKey", scopeKey.team(team.id)),
    )
    .collect();
  return rows.filter((row) => row.archivedAt === undefined).map(stripSystem);
}

/** The view of this workspace the caller can read, else `NOT_FOUND` (an unreadable scope hides the row). */
async function loadView(ctx: ReadCtx, access: Access, viewId: string): Promise<View> {
  const row = await ctx.db
    .query("views")
    .withIndex("by_logical_id", (q) => q.eq("id", viewId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "View not found");
  }
  return row;
}

type TargetScope = { scopeKey: string; teamId?: string };

/**
 * A scope a view may live in and the caller may write: their own `user:` scope, or the scope of a
 * team they can write. The workspace scope has no views yet; any other scope is not theirs.
 */
async function resolveTargetScope(
  ctx: ReadCtx,
  access: Access,
  value: string,
  field: string,
): Promise<TargetScope> {
  let parsed;
  try {
    parsed = parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) {
      throw appError("VALIDATION", `${field} is not a scope key`, { field });
    }
    throw error;
  }
  if (parsed.kind === "ws") {
    throw appError("VALIDATION", "Workspace views are not available yet", { field });
  }
  if (parsed.kind === "user") {
    if (parsed.memberId !== access.member.id) {
      throw appError("FORBIDDEN", "A view lives in your own scope or in a team you can write");
    }
    return { scopeKey: value };
  }
  const team = await loadTeam(ctx, access, parsed.teamId);
  if (!canWrite(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  return { scopeKey: scopeKey.team(team.id), teamId: team.id };
}

function parseFiltersOrThrow(raw: unknown): ViewFiltersV1 {
  const parsed = parseViewFilters(raw);
  if (parsed.ok) return parsed.filters;
  throw appError(
    "VALIDATION",
    parsed.reason === "unsupported-version"
      ? "filters.v is not supported by this server"
      : "filters do not match the v1 schema",
    { field: "filters" },
  );
}

function parseDisplayOrThrow(raw: unknown): ViewDisplay {
  const parsed = viewDisplaySchema.safeParse(raw);
  if (!parsed.success) throw appError("VALIDATION", "display is not valid", { field: "display" });
  return parsed.data;
}

/**
 * A team view must not name another team's ids (it would show their names to every reader): the
 * view is filtered to exactly its team, and each id it names resolves in that team, in the `ws`
 * scope, or among the workspace's members.
 */
async function validateTeamFilters(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
  filters: ViewFiltersV1,
): Promise<void> {
  const fail = (field: string, message: string): never => {
    throw appError("VALIDATION", message, { field: `filters.${field}` });
  };
  if (filters.teams?.length !== 1 || filters.teams[0] !== teamId) {
    fail("teams", "A team view is filtered to exactly its own team");
  }
  const ids = collectFilterIds(filters);
  const team = scopeKey.team(teamId);

  for (const statusId of ids.statusIds) {
    const status = await ctx.db
      .query("statuses")
      .withIndex("by_logical_id", (q) => q.eq("id", statusId))
      .first();
    if (status === null || status.workspaceId !== access.workspaceId || status.teamId !== teamId) {
      fail("statusIds", "A status does not belong to this team");
    }
  }
  for (const memberId of ids.assignee) {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first();
    if (member === null || member.workspaceId !== access.workspaceId) {
      fail("assignee", "An assignee is not a member of this workspace");
    }
  }
  for (const labelId of ids.labels) {
    const label = await ctx.db
      .query("labels")
      .withIndex("by_logical_id", (q) => q.eq("id", labelId))
      .first();
    if (
      label === null ||
      label.workspaceId !== access.workspaceId ||
      (label.scopeKey !== team && label.scopeKey !== "ws")
    ) {
      fail("labels", "A label does not belong to this team");
    }
  }
  for (const projectId of ids.project) {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_logical_id", (q) => q.eq("id", projectId))
      .first();
    if (
      project === null ||
      project.workspaceId !== access.workspaceId ||
      (project.scopeKey !== team && project.scopeKey !== "ws")
    ) {
      fail("project", "A project does not belong to this team");
    }
  }
}

/** Throws when the view's stored filters come from a newer build: it can be archived, nothing else. */
function requireEditableFilters(view: View): void {
  const parsed = parseViewFilters(view.filters);
  if (!parsed.ok && parsed.reason === "unsupported-version") {
    throw appError("CONFLICT", "This view was made by a newer version and cannot be changed", {
      reason: "newerVersion",
    });
  }
}

/**
 * Who edits or archives a view: the owner of a private view; for a team view its creator, the
 * team's lead or an admin, each with write access to the team. The guarded reader already hides
 * a private view from everyone else.
 */
function requireCanEdit(access: Access, view: View): void {
  if (view.scopeKey.startsWith("user:")) {
    if (view.scopeKey !== scopeKey.user(access.member.id)) {
      throw appError("NOT_FOUND", "View not found");
    }
    return;
  }
  const teamId = view.teamId;
  if (teamId === undefined || !canWrite(access, view.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const isCreator = view.createdBy.kind === "member" && view.createdBy.id === access.member.id;
  if (!isCreator && !access.leadTeamIds.has(teamId) && !access.isAdmin) {
    throw appError("FORBIDDEN", "Only the creator, a team lead or an admin can change this view");
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function createView(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    viewId: string;
    scopeKey: string;
    name: string;
    filters: unknown;
    display: unknown;
  },
): Promise<{ viewId: string }> {
  requireMemberActor(access);
  const target = await resolveTargetScope(ctx, access, input.scopeKey, "scopeKey");
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "view",
    rootId: input.viewId,
    scopeKey: target.scopeKey,
  });
  if (replay !== null) return { viewId: input.viewId };
  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.viewId, "viewId");
  const taken = await ctx.db
    .query("views")
    .withIndex("by_logical_id", (q) => q.eq("id", input.viewId))
    .first();
  if (taken !== null) throw appError("CONFLICT", "viewId is already used", { field: "viewId" });

  const name = validateName(input.name, "name");
  const filters = parseFiltersOrThrow(input.filters);
  const display = parseDisplayOrThrow(input.display);
  if (target.teamId !== undefined) await validateTeamFilters(ctx, access, target.teamId, filters);

  const now = Date.now();
  const row = {
    id: input.viewId,
    workspaceId: access.workspaceId,
    scopeKey: target.scopeKey,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    ...(target.teamId === undefined ? {} : { teamId: target.teamId }),
    name,
    filters,
    display,
  };
  await ctx.db.insert("views", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: target.scopeKey as `user:${string}`,
    rootKind: "view",
    rootId: input.viewId,
    rootRev: 1,
    entityKind: "view",
    entityId: input.viewId,
    patch: row,
  });
  return { viewId: input.viewId };
}

export async function updateView(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    viewId: string;
    name?: string;
    filters?: unknown;
    display?: unknown;
  },
): Promise<null> {
  requireMemberActor(access);
  const view = await loadView(ctx, access, input.viewId);
  requireCanEdit(access, view);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "view",
    rootId: view.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (view.archivedAt !== undefined) throw appError("CONFLICT", "The view is archived");
  requireEditableFilters(view);

  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = validateName(input.name, "name");
    if (name !== view.name) patch.name = name;
  }
  if (input.filters !== undefined) {
    const filters = parseFiltersOrThrow(input.filters);
    if (view.teamId !== undefined) await validateTeamFilters(ctx, access, view.teamId, filters);
    if (!same(filters, view.filters)) patch.filters = filters;
  }
  if (input.display !== undefined) {
    const display = parseDisplayOrThrow(input.display);
    if (!same(display, view.display)) patch.display = display;
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = view.rev + 1;
  await ctx.db.patch(view._id, { ...patch, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: view.scopeKey as `user:${string}`,
    rootKind: "view",
    rootId: view.id,
    rootRev: rev,
    entityKind: "view",
    entityId: view.id,
    patch,
  });
  return null;
}

/** Deleting a view archives it: archived rows never match or show, and nothing is hard-deleted. */
export async function archiveView(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; viewId: string },
): Promise<null> {
  requireMemberActor(access);
  const view = await loadView(ctx, access, input.viewId);
  requireCanEdit(access, view);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "view",
    rootId: view.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (view.archivedAt !== undefined) return null;

  const now = Date.now();
  const rev = view.rev + 1;
  await ctx.db.patch(view._id, { archivedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "archive",
    scopeKey: view.scopeKey as `user:${string}`,
    rootKind: "view",
    rootId: view.id,
    rootRev: rev,
    entityKind: "view",
    entityId: view.id,
    patch: { archivedAt: now },
  });
  return null;
}

/**
 * Moves a view between the creator's own `user:` scope and a team they can write: private to
 * shared and back. Only the creator moves it: a lead who switched another member's team view to
 * private would take it from the team. One `exit` in the old scope and one `enter` in the new.
 */
export async function moveView(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; viewId: string; toScopeKey: string },
): Promise<null> {
  requireMemberActor(access);
  const view = await loadView(ctx, access, input.viewId);
  const isCreator = view.createdBy.kind === "member" && view.createdBy.id === access.member.id;
  if (!isCreator) throw appError("FORBIDDEN", "Only the creator can move a view");
  const target = await resolveTargetScope(ctx, access, input.toScopeKey, "toScopeKey");
  if (!canWrite(access, view.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to the view's current scope");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "enter",
    rootKind: "view",
    rootId: view.id,
    scopeKey: target.scopeKey,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (view.archivedAt !== undefined) throw appError("CONFLICT", "The view is archived");
  if (view.scopeKey === target.scopeKey) {
    throw appError("VALIDATION", "The view is already in this scope", { field: "toScopeKey" });
  }
  requireEditableFilters(view);
  if (target.teamId !== undefined) {
    await validateTeamFilters(ctx, access, target.teamId, parseFiltersOrThrow(view.filters));
  }

  const now = Date.now();
  const rev = view.rev + 1;
  const fromScope = view.scopeKey;
  await ctx.db.patch(view._id, {
    scopeKey: target.scopeKey,
    teamId: target.teamId, // `undefined` clears it on a move to a private scope
    rev,
    updatedAt: now,
  });
  const after: Record<string, unknown> = {
    ...view,
    scopeKey: target.scopeKey,
    rev,
    updatedAt: now,
  };
  if (target.teamId === undefined) delete after.teamId;
  else after.teamId = target.teamId;

  await ctx.sys.appendOperation({
    operationId: `${input.operationId}:exit`,
    kind: "exit",
    scopeKey: fromScope as `user:${string}`,
    fromScopeKey: fromScope as `user:${string}`,
    rootKind: "view",
    rootId: view.id,
    rootRev: rev,
    entityKind: "view",
    entityId: view.id,
    patch: {},
  });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "enter",
    scopeKey: target.scopeKey as `user:${string}`,
    fromScopeKey: fromScope as `user:${string}`,
    rootKind: "view",
    rootId: view.id,
    rootRev: rev,
    entityKind: "view",
    entityId: view.id,
    patch: toLogicalRow("views", after),
  });
  return null;
}
