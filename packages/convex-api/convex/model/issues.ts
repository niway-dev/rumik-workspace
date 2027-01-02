import {
  isLogicalId,
  scopeKey,
  type Actor,
  type ScopeKey,
  type OperationSource,
} from "@rumik/domain/scope";
import { isOpenSprint } from "@rumik/domain/sprints";
import { generateKeyBetween } from "fractional-indexing";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { appendOperationWith, type Access } from "../lib/guard";
import {
  normalizeIssueDocIdsForCreate,
  resolveIssueDocIdsUpdate,
  syncIssueDocLinks,
} from "../lib/issueDocLinks";
import { formatIssueKey, parseIssueKey } from "../lib/issueKey";
import { canRead, canWrite } from "../lib/policy";
import { publicDocRemoval } from "../lib/validators";
import { loadLabel } from "./labels";
import { loadProject } from "./projects";
import { loadSprint } from "./sprints";
import { loadStatus } from "./statuses";
import { loadTeam } from "./teams";
import { validateDate, validateDateOrder } from "./validation";
import { requireTrialIssueQuota } from "../lib/trialQuotas";
import { claimAttachments } from "./attachments";
import { commitBody, parseDescriptionJson } from "./children";
import { emitNotification } from "./notifications";
import { requireMemberActor } from "./access";
import {
  asMemberAccess,
  findReplay,
  notificationActor,
  requireLogicalId,
  stripSystem,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

type Issue = Doc<"issues">;
export type OperationMeta = {
  operationId: string;
  source: OperationSource;
  actor: Actor;
  /** An agent call: the delegating member. */
  onBehalfOf?: Actor;
};

const MAX_TITLE = 500;
const MAX_LABELS = 25;
const MAX_SORT_KEY = 64;
const ACTIVITY_LIMIT = 200;
/** A move is one entry: its `enter` (the `exit` is the same event in the old scope). */
const ACTIVITY_KINDS = ["create", "update", "archive", "enter"] as const;

export type IssueView = Omit<Issue, "_id" | "_creationTime"> & { key: string };

/** The row's logical fields plus `key`; never `_id`. `rev` and `archivedAt` are row fields. */
export function toIssueView(row: Issue, prefix: string): IssueView {
  return { ...stripSystem(row), key: formatIssueKey(prefix, row.number) };
}

export async function workspaceOf(ctx: ReadCtx, access: Access) {
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", access.workspaceId))
    .first();
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
  return workspace;
}

/** The issue id is a client-minted UUIDv7 (the operation id is checked by `requireLogicalId`). */
function requireIssueId(issueId: string): void {
  if (!isLogicalId(issueId)) {
    throw appError("VALIDATION", "issueId must be a UUIDv7", { field: "issueId" });
  }
}

/** The issue of this workspace the caller can read, else `NOT_FOUND`. */
export async function loadIssue(ctx: ReadCtx, access: Access, issueId: string): Promise<Issue> {
  const row = await ctx.db
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", issueId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Issue not found");
  }
  return row;
}

function bySortKey(a: Issue, b: Issue): number {
  // Plain code-unit order: fractional-indexing keys are ordered that way, not by locale.
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function validateSortKey(value: string): string {
  let valid = value.length >= 1 && value.length <= MAX_SORT_KEY;
  if (valid) {
    try {
      generateKeyBetween(value, null);
    } catch {
      valid = false;
    }
  }
  if (!valid)
    throw appError("VALIDATION", "sortKey is not a valid order key", { field: "sortKey" });
  return value;
}

function validateTitle(value: string): string {
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_TITLE) {
    throw appError("VALIDATION", `title must be 1 to ${MAX_TITLE} characters`, { field: "title" });
  }
  return title;
}

function validatePriority(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 4) {
    throw appError("VALIDATION", "priority must be an integer from 0 to 4", { field: "priority" });
  }
  return value;
}

function validateEstimate(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw appError("VALIDATION", "estimate must be an integer of 0 or more", {
      field: "estimate",
    });
  }
  return value;
}

/** Every label is distinct and lives in `ws` or the issue's team. */
async function validateLabelIds(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
  labelIds: string[],
): Promise<string[]> {
  if (labelIds.length > MAX_LABELS) {
    throw appError("VALIDATION", `an issue has at most ${MAX_LABELS} labels`, {
      field: "labelIds",
    });
  }
  if (new Set(labelIds).size !== labelIds.length) {
    throw appError("VALIDATION", "labelIds must be distinct", { field: "labelIds" });
  }
  for (const id of labelIds) {
    const label = await loadLabelOrInvalid(ctx, access, id);
    if (label.scopeKey !== scopeKey.ws() && label.scopeKey !== scopeKey.team(teamId)) {
      throw appError("VALIDATION", "A label is outside the issue's scope", { field: "labelIds" });
    }
  }
  return labelIds;
}

async function loadLabelOrInvalid(ctx: ReadCtx, access: Access, id: string) {
  try {
    return await loadLabel(ctx, access, id);
  } catch {
    throw appError("VALIDATION", "A label does not exist", { field: "labelIds" });
  }
}

async function validateProjectId(ctx: ReadCtx, access: Access, teamId: string, id: string) {
  let project: Doc<"projects">;
  try {
    project = await loadProject(ctx, access, id);
  } catch {
    throw appError("VALIDATION", "The project does not exist", { field: "projectId" });
  }
  if (project.scopeKey !== scopeKey.ws() && project.scopeKey !== scopeKey.team(teamId)) {
    throw appError("VALIDATION", "The project is outside the issue's scope", {
      field: "projectId",
    });
  }
}

async function validateSprintId(ctx: ReadCtx, access: Access, teamId: string, id: string) {
  let sprint: Doc<"sprints">;
  try {
    sprint = await loadSprint(ctx, access, id);
  } catch {
    throw appError("VALIDATION", "The sprint does not exist", { field: "sprintId" });
  }
  if (sprint.teamId !== teamId) {
    throw appError("VALIDATION", "The sprint belongs to another team", { field: "sprintId" });
  }
  if (!isOpenSprint(sprint)) {
    throw appError("VALIDATION", "The sprint is closed", { field: "sprintId", reason: "closed" });
  }
}

/** The sprint a new issue starts in; a no-longer-open sprint of the team is dropped (docs/features/sprints.md). */
async function sprintForCreate(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
  id: string,
): Promise<string | undefined> {
  let sprint: Doc<"sprints">;
  try {
    sprint = await loadSprint(ctx, access, id);
  } catch {
    throw appError("VALIDATION", "The sprint does not exist", { field: "sprintId" });
  }
  if (sprint.teamId === teamId && !isOpenSprint(sprint)) return undefined;
  await validateSprintId(ctx, access, teamId, id);
  return id;
}

async function validateStatusId(ctx: ReadCtx, access: Access, teamId: string, id: string) {
  let status: Doc<"statuses">;
  try {
    status = await loadStatus(ctx, access, id);
  } catch {
    throw appError("VALIDATION", "The status does not exist", { field: "statusId" });
  }
  if (status.teamId !== teamId) {
    throw appError("VALIDATION", "The status belongs to another team", { field: "statusId" });
  }
  return status;
}

/** An active member who can read the team: a team member, or an owner or admin. */
export async function validateAssignee(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
  memberId: string,
) {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== access.workspaceId || member.status !== "active") {
    throw appError("VALIDATION", "The assignee must be an active member", {
      field: "assigneeMemberId",
    });
  }
  if (member.role === "member") {
    const row = await ctx.db
      .query("teamMembers")
      .withIndex("by_ws_team_member", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("teamId", teamId).eq("memberId", memberId),
      )
      .first();
    if (row === null || row.archivedAt !== undefined) {
      throw appError("VALIDATION", "The assignee cannot read this team", {
        field: "assigneeMemberId",
      });
    }
  }
}

async function validateParent(ctx: ReadCtx, access: Access, parentId: string, selfId: string) {
  if (parentId === selfId) {
    throw appError("VALIDATION", "An issue cannot be its own parent", { field: "parentIssueId" });
  }
  let parent: Issue | null = null;
  try {
    parent = await loadIssue(ctx, access, parentId);
  } catch {
    parent = null;
  }
  if (parent === null) {
    throw appError("VALIDATION", "The parent issue does not exist", { field: "parentIssueId" });
  }
  if (parent.deletedAt !== undefined) {
    throw appError("CONFLICT", "The parent issue is in the Trash", { reason: "deleted" });
  }
}

/** The completion timestamps a status category implies, as the patch to apply. */
export function completionFor(
  category: Doc<"statuses">["category"],
  now: number,
): { completedAt: number | undefined; canceledAt: number | undefined } {
  if (category === "completed") return { completedAt: now, canceledAt: undefined };
  if (category === "canceled") return { completedAt: undefined, canceledAt: now };
  return { completedAt: undefined, canceledAt: undefined };
}

export type IssueCreateInput = {
  issueId: string;
  teamId: string;
  title: string;
  statusId?: string;
  priority?: number;
  labelIds?: string[];
  assigneeMemberId?: string;
  projectId?: string;
  /** An open sprint of the team: the issue is born in it (the New menu prefills the current one). */
  sprintId?: string;
  parentIssueId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  sortKey?: string;
  /** The document that specifies this issue; every member of the issue's team must be able to read it. */
  specDocId?: string;
  /** Other documents linked to this issue, in order; at most 20, none equal to `specDocId`. */
  docIds?: string[];
  /** The description as ProseMirror JSON text; written as the issue's body in the same mutation. */
  descriptionJson?: string;
};

/**
 * `specDocId` must name a doc every member of the issue's team can read (`ws`, the team's own scope
 * or an active grant to the team). A missing, archived or unreadable doc is the same `VALIDATION`,
 * so the field does not tell a caller which docs exist.
 */
export async function validateSpecDocId(
  ctx: WriteCtx,
  docId: string,
  teamId: string,
): Promise<void> {
  if (!(await ctx.sys.teamCanReadDoc(docId, teamId))) {
    throw appError("VALIDATION", "specDocId must be a document the whole team can read", {
      field: "specDocId",
    });
  }
}

export async function applyIssueCreate(
  ctx: WriteCtx,
  access: Access,
  input: IssueCreateInput,
  meta: OperationMeta,
): Promise<{ issueId: string; number: number; key: string; rev: number }> {
  const team = await loadTeam(ctx, access, input.teamId);
  if (!canWrite(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  requireIssueId(input.issueId);
  await requireTrialIssueQuota(ctx.sys.db, access.workspaceId);

  const title = validateTitle(input.title);
  const priority = validatePriority(input.priority ?? 0);
  const labelIds = await validateLabelIds(ctx, access, team.id, input.labelIds ?? []);
  const statusId =
    input.statusId ?? team.defaultStatusId ?? (await firstStatusId(ctx, access, team.id));
  const status = await validateStatusId(ctx, access, team.id, statusId);
  if (input.estimate !== undefined) validateEstimate(input.estimate);
  if (input.assigneeMemberId !== undefined) {
    await validateAssignee(ctx, access, team.id, input.assigneeMemberId);
  }
  if (input.projectId !== undefined) await validateProjectId(ctx, access, team.id, input.projectId);
  const sprintId =
    input.sprintId === undefined
      ? undefined
      : await sprintForCreate(ctx, access, team.id, input.sprintId);
  if (input.startDate !== undefined) validateDate(input.startDate, "startDate");
  if (input.dueDate !== undefined) validateDate(input.dueDate, "dueDate");
  validateDateOrder(input.startDate, input.dueDate, "startDate", "dueDate");
  if (input.parentIssueId !== undefined) {
    await validateParent(ctx, access, input.parentIssueId, input.issueId);
  }
  if (input.specDocId !== undefined) await validateSpecDocId(ctx, input.specDocId, team.id);
  const docIds = await normalizeIssueDocIdsForCreate(ctx, team.id, {
    ...(input.docIds === undefined ? {} : { docIds: input.docIds }),
    ...(input.specDocId === undefined ? {} : { specDocId: input.specDocId }),
  });
  const descriptionJson =
    input.descriptionJson === undefined
      ? undefined
      : parseDescriptionJson(input.descriptionJson, "descriptionJson");
  const sortKey =
    input.sortKey === undefined
      ? await nextSortKey(ctx, access, team.id)
      : validateSortKey(input.sortKey);

  const knownOps = await ctx.sys.db
    .query("operations")
    .withIndex("by_ws_root", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("rootId", input.issueId),
    )
    .collect();
  // Keep both raw lookups, or a taken id looks free: docs/features/issues.md
  const known = await ctx.sys.issueScope(input.issueId, access.workspaceId);
  const sameIdDoc = await ctx.sys.docRoot(input.issueId);
  if (
    known.kind !== "absent" ||
    sameIdDoc.kind !== "absent" ||
    knownOps.some((op) => op.rootKind === "issue")
  ) {
    throw appError("CONFLICT", "issueId is already used", { field: "issueId" });
  }

  const workspace = await workspaceOf(ctx, access);
  const number = await ctx.sys.allocateIssueNumber();
  const now = Date.now();
  const completion = completionFor(status.category, now);
  const fields = {
    number,
    teamId: team.id,
    title,
    statusId,
    priority,
    labelIds,
    sortKey,
    ...(input.assigneeMemberId === undefined ? {} : { assigneeMemberId: input.assigneeMemberId }),
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    ...(sprintId === undefined ? {} : { sprintId }),
    ...(input.parentIssueId === undefined ? {} : { parentIssueId: input.parentIssueId }),
    ...(input.estimate === undefined ? {} : { estimate: input.estimate }),
    ...(input.startDate === undefined ? {} : { startDate: input.startDate }),
    ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
    ...(input.specDocId === undefined ? {} : { specDocId: input.specDocId }),
    ...(docIds === undefined ? {} : { docIds }),
    ...(completion.completedAt === undefined ? {} : { completedAt: completion.completedAt }),
    ...(completion.canceledAt === undefined ? {} : { canceledAt: completion.canceledAt }),
  };
  const scope = scopeKey.team(team.id);
  const row = {
    id: input.issueId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: meta.actor,
    updatedBy: meta.actor,
    ...fields,
  };
  const insertedId = await ctx.db.insert("issues", row);
  if (docIds !== undefined) {
    await syncIssueDocLinks(ctx.sys.db, access.workspaceId, input.issueId, docIds);
  }
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "create",
    scopeKey: scope,
    rootKind: "issue",
    rootId: input.issueId,
    rootRev: 1,
    entityKind: "issue",
    entityId: input.issueId,
    patch: row,
  });
  if (descriptionJson !== undefined) {
    const root = await ctx.db.get(insertedId);
    if (root === null) throw appError("INTERNAL", "The issue was not written");
    // Every image the description names is claimed by this issue, so a failure rolls the create back.
    await claimAttachments(
      ctx,
      access,
      { rootKind: "issue", rootId: input.issueId },
      JSON.parse(descriptionJson),
    );
    // The body rides under a derived operation id (the create already holds `meta.operationId`),
    // with the create's source and delegator, so its `pointer` follows the `create` in this scope.
    await commitBody(ctx, { workspaceId: access.workspaceId, actor: meta.actor }, "issue", root, {
      operationId: `${meta.operationId}:body`,
      existing: null,
      contentJson: descriptionJson,
      content: null, // an issue body keeps no search text or revision, so nothing reads it
      source: meta.actor.kind === "agent" ? "agent" : "save",
      envelope: { source: meta.source, onBehalfOf: meta.onBehalfOf },
    });
  }
  const key = formatIssueKey(workspace.issuePrefix, number);
  if (input.assigneeMemberId !== undefined) {
    await emitNotification(ctx, asMemberAccess(access), {
      recipientMemberId: input.assigneeMemberId,
      ...notificationActor(access),
      kind: "assigned",
      bucket: "waiting",
      issueId: input.issueId,
      teamId: team.id,
      issueKey: key,
      issueTitle: title,
    });
  }
  return {
    issueId: input.issueId,
    number,
    key,
    rev: 1,
  };
}

/** A team created before statuses existed has no `defaultStatusId`; use its first status. */
async function firstStatusId(ctx: ReadCtx, access: Access, teamId: string): Promise<string> {
  const first = await ctx.db
    .query("statuses")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", teamId))
    .first();
  if (first === null)
    throw appError("VALIDATION", "The team has no statuses", { field: "statusId" });
  return first.id;
}

export async function nextSortKey(ctx: ReadCtx, access: Access, teamId: string): Promise<string> {
  const last = await ctx.db
    .query("issues")
    .withIndex("by_ws_team_sort", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", teamId),
    )
    .order("desc")
    .first();
  return generateKeyBetween(last?.sortKey ?? null, null);
}

export type IssuePatch = {
  title?: string;
  statusId?: string;
  priority?: number;
  labelIds?: string[];
  assigneeMemberId?: string | null;
  projectId?: string | null;
  /** A sprint of the issue's team that is open; `null` takes the issue out of its sprint. */
  sprintId?: string | null;
  parentIssueId?: string | null;
  estimate?: number | null;
  startDate?: string | null;
  dueDate?: string | null;
  sortKey?: string;
  specDocId?: string | null;
  /** Replaces the whole list; `[]` clears it. Never contains `specDocId`. */
  docIds?: string[];
};

export async function applyIssueUpdate(
  ctx: WriteCtx,
  access: Access,
  input: { issueId: string; patch: IssuePatch },
  meta: OperationMeta,
  options?: { take?: boolean; quiet?: boolean },
): Promise<{ rev: number }> {
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey))
    throw appError("FORBIDDEN", "No write access to this team");
  const patch = input.patch;
  if (Object.keys(patch).length === 0) {
    throw appError("VALIDATION", "patch must change at least one field", { field: "patch" });
  }

  // `set` is what the row gets (`undefined` clears a field); `opPatch` is what the operation records.
  const set: Record<string, unknown> = {};
  const opPatch: Record<string, unknown> = {};
  const changed = (key: string, next: unknown, stored: unknown, opValue = next) => {
    if (next === stored) return;
    set[key] = next;
    opPatch[key] = opValue;
  };

  if (patch.title !== undefined) changed("title", validateTitle(patch.title), issue.title);
  if (patch.priority !== undefined) {
    changed("priority", validatePriority(patch.priority), issue.priority);
  }
  let status: Doc<"statuses"> | null = null;
  if (patch.statusId !== undefined) {
    status = await validateStatusId(ctx, access, issue.teamId, patch.statusId);
    changed("statusId", patch.statusId, issue.statusId);
  }
  if (patch.labelIds !== undefined) {
    const labelIds = await validateLabelIds(ctx, access, issue.teamId, patch.labelIds);
    const sameSet =
      labelIds.length === issue.labelIds.length &&
      labelIds.every((id) => issue.labelIds.includes(id));
    if (!sameSet) {
      set.labelIds = labelIds;
      opPatch.labelIds = labelIds;
    }
  }
  if (patch.assigneeMemberId !== undefined) {
    if (patch.assigneeMemberId !== null) {
      await validateAssignee(ctx, access, issue.teamId, patch.assigneeMemberId);
    }
    changed(
      "assigneeMemberId",
      patch.assigneeMemberId ?? undefined,
      issue.assigneeMemberId,
      patch.assigneeMemberId,
    );
  }
  if (patch.projectId !== undefined) {
    if (patch.projectId !== null) {
      await validateProjectId(ctx, access, issue.teamId, patch.projectId);
    }
    changed("projectId", patch.projectId ?? undefined, issue.projectId, patch.projectId);
  }
  if (patch.sprintId !== undefined) {
    // Leaving a sprint is always allowed, even a closed one; entering needs an open sprint of the team.
    if (patch.sprintId !== null && patch.sprintId !== issue.sprintId) {
      await validateSprintId(ctx, access, issue.teamId, patch.sprintId);
    }
    changed("sprintId", patch.sprintId ?? undefined, issue.sprintId, patch.sprintId);
  }
  if (patch.parentIssueId !== undefined) {
    if (patch.parentIssueId !== null) {
      await validateParent(ctx, access, patch.parentIssueId, issue.id);
    }
    changed(
      "parentIssueId",
      patch.parentIssueId ?? undefined,
      issue.parentIssueId,
      patch.parentIssueId,
    );
  }
  if (patch.estimate !== undefined) {
    if (patch.estimate !== null) validateEstimate(patch.estimate);
    changed("estimate", patch.estimate ?? undefined, issue.estimate, patch.estimate);
  }
  if (patch.specDocId !== undefined) {
    if (patch.specDocId !== null) await validateSpecDocId(ctx, patch.specDocId, issue.teamId);
    changed("specDocId", patch.specDocId ?? undefined, issue.specDocId, patch.specDocId);
  }
  const docIdsUpdate = await resolveIssueDocIdsUpdate(
    ctx,
    issue.teamId,
    {
      ...(issue.docIds === undefined ? {} : { docIds: issue.docIds }),
      ...(issue.specDocId === undefined ? {} : { specDocId: issue.specDocId }),
    },
    {
      ...(patch.docIds === undefined ? {} : { docIds: patch.docIds }),
      ...(patch.specDocId === undefined ? {} : { specDocId: patch.specDocId }),
    },
  );
  if (docIdsUpdate.changed) {
    set.docIds = docIdsUpdate.value;
    opPatch.docIds = docIdsUpdate.opValue;
  }
  if (patch.startDate !== undefined && patch.startDate !== null) {
    validateDate(patch.startDate, "startDate");
  }
  if (patch.dueDate !== undefined && patch.dueDate !== null) validateDate(patch.dueDate, "dueDate");
  if (patch.startDate !== undefined) {
    changed("startDate", patch.startDate ?? undefined, issue.startDate, patch.startDate);
  }
  if (patch.dueDate !== undefined) {
    changed("dueDate", patch.dueDate ?? undefined, issue.dueDate, patch.dueDate);
  }
  validateDateOrder(
    "startDate" in set ? (set.startDate as string | undefined) : issue.startDate,
    "dueDate" in set ? (set.dueDate as string | undefined) : issue.dueDate,
    "startDate",
    "dueDate",
  );
  if (patch.sortKey !== undefined)
    changed("sortKey", validateSortKey(patch.sortKey), issue.sortKey);

  if (issue.deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
  if (issue.archivedAt !== undefined) throw appError("CONFLICT", "The issue is archived");
  if (Object.keys(set).length === 0) return { rev: issue.rev };

  if ("assigneeMemberId" in set) {
    set.takenAt = undefined;
    if (issue.takenAt !== undefined) opPatch.takenAt = null;
  }
  const now = Date.now();
  if (options?.take === true) {
    set.takenAt = now;
    opPatch.takenAt = now;
  }
  set.updatedBy = meta.actor;
  opPatch.updatedBy = meta.actor;
  if (status !== null && "statusId" in set) {
    const completion = completionFor(status.category, now);
    // A same-kind status change keeps the first timestamp.
    const completedAt =
      completion.completedAt !== undefined ? (issue.completedAt ?? now) : undefined;
    const canceledAt = completion.canceledAt !== undefined ? (issue.canceledAt ?? now) : undefined;
    changed("completedAt", completedAt, issue.completedAt, completedAt ?? null);
    changed("canceledAt", canceledAt, issue.canceledAt, canceledAt ?? null);
  }

  const rev = issue.rev + 1;
  await ctx.db.patch(issue._id, { ...set, rev, updatedAt: now });
  if (docIdsUpdate.changed) {
    await syncIssueDocLinks(ctx.sys.db, access.workspaceId, issue.id, docIdsUpdate.value ?? []);
  }
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: issue.scopeKey as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: opPatch,
  });

  const newAssignee =
    "assigneeMemberId" in set && typeof set.assigneeMemberId === "string"
      ? set.assigneeMemberId
      : null;
  const statusChanged = "statusId" in set;
  const statusRecipients = new Set<string>();
  if (statusChanged) {
    const assignee = "assigneeMemberId" in set ? newAssignee : (issue.assigneeMemberId ?? null);
    if (assignee !== null) statusRecipients.add(assignee);
    const creator = issue.createdBy.kind === "member" ? issue.createdBy.id : null;
    if (creator !== null) statusRecipients.add(creator);
    statusRecipients.delete(access.member.id);
  }
  if (options?.quiet !== true && (newAssignee !== null || statusRecipients.size > 0)) {
    const workspace = await workspaceOf(ctx, access);
    const key = formatIssueKey(workspace.issuePrefix, issue.number);
    const title = typeof set.title === "string" ? set.title : issue.title;
    if (newAssignee !== null) {
      await emitNotification(ctx, asMemberAccess(access), {
        recipientMemberId: newAssignee,
        ...notificationActor(access),
        kind: "assigned",
        bucket: "waiting",
        issueId: issue.id,
        teamId: issue.teamId,
        issueKey: key,
        issueTitle: title,
      });
    }
    for (const recipient of statusRecipients) {
      await emitNotification(ctx, asMemberAccess(access), {
        recipientMemberId: recipient,
        ...notificationActor(access),
        kind: "status_changed",
        bucket: "subscribed",
        issueId: issue.id,
        teamId: issue.teamId,
        issueKey: key,
        issueTitle: title,
      });
    }
  }
  return { rev };
}

export async function applyIssueArchive(
  ctx: WriteCtx,
  access: Access,
  input: { issueId: string },
  meta: OperationMeta,
): Promise<{ rev: number }> {
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey))
    throw appError("FORBIDDEN", "No write access to this team");
  if (issue.archivedAt !== undefined) return { rev: issue.rev };

  const now = Date.now();
  const rev = issue.rev + 1;
  await ctx.db.patch(issue._id, { archivedAt: now, rev, updatedAt: now, updatedBy: meta.actor });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "archive",
    scopeKey: issue.scopeKey as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: { archivedAt: now, updatedBy: meta.actor },
  });
  return { rev };
}

/**
 * The attribution of one operation of this call: the caller as `actor`, the delegator as
 * `onBehalfOf` for an agent, and the request's source (`"app"` for a member, unless `fallbackSource`
 * says where the work came from, e.g. the changeset a member publishes).
 */
export const operationMeta = (
  access: Access,
  operationId: string,
  fallbackSource?: OperationSource,
): OperationMeta => ({
  operationId,
  source: access.source ?? fallbackSource ?? "app",
  actor: access.actor,
  ...(access.onBehalfOf === undefined ? {} : { onBehalfOf: access.onBehalfOf }),
});

export async function createIssue(
  ctx: WriteCtx,
  access: Access,
  input: IssueCreateInput & { operationId: string },
): Promise<{ issueId: string; number: number; key: string }> {
  const { operationId, ...rest } = input;
  const team = await loadTeam(ctx, access, input.teamId);
  if (!canWrite(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const replay = await findReplay(ctx, access, operationId, {
    kind: "create",
    rootKind: "issue",
    rootId: input.issueId,
    scopeKey: scopeKey.team(team.id),
  });
  requireLogicalId(operationId, "operationId");
  if (replay !== null) {
    const workspace = await workspaceOf(ctx, access);
    const number = (replay.patch as { number: number }).number;
    return {
      issueId: input.issueId,
      number,
      key: formatIssueKey(workspace.issuePrefix, number),
    };
  }
  const { issueId, number, key } = await applyIssueCreate(
    ctx,
    access,
    rest,
    operationMeta(access, operationId),
  );
  return { issueId, number, key };
}

export async function updateIssue(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; issueId: string; patch: IssuePatch },
): Promise<{ rev: number }> {
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "issue",
    rootId: input.issueId,
  });
  if (replay !== null) return { rev: replay.rootRev ?? 0 };
  requireLogicalId(input.operationId, "operationId");
  return await applyIssueUpdate(ctx, access, input, operationMeta(access, input.operationId));
}

export async function archiveIssue(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; issueId: string },
): Promise<null> {
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "issue",
    rootId: input.issueId,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  await applyIssueArchive(ctx, access, input, operationMeta(access, input.operationId));
  return null;
}

export type TakeIssueResult = { taken: true } | { taken: false; assigneeMemberId: string };

function isOwnTakeOperation(operation: Doc<"operations">, access: Access): boolean {
  if (operation.actor.kind !== "member" || operation.actor.id !== access.member.id) return false;
  const patch = operation.patch as Record<string, unknown> | null;
  return (
    patch !== null &&
    patch.assigneeMemberId === access.member.id &&
    typeof patch.takenAt === "number"
  );
}

export async function takeIssue(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; issueId: string; sprintId?: string },
): Promise<TakeIssueResult> {
  requireMemberActor(access);
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey))
    throw appError("FORBIDDEN", "No write access to this team");
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "issue",
    rootId: input.issueId,
  });
  if (replay !== null && isOwnTakeOperation(replay, access)) return { taken: true };
  requireLogicalId(input.operationId, "operationId");
  if (issue.deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
  if (issue.archivedAt !== undefined) throw appError("CONFLICT", "The issue is archived");
  if (issue.assigneeMemberId === access.member.id) return { taken: true };
  if (issue.assigneeMemberId !== undefined) {
    return { taken: false, assigneeMemberId: issue.assigneeMemberId };
  }
  if (replay !== null) {
    throw appError("CONFLICT", "operationId was used by another operation", {
      operationId: input.operationId,
    });
  }
  const patch: IssuePatch = { assigneeMemberId: access.member.id };
  if (input.sprintId !== undefined) patch.sprintId = input.sprintId;
  await applyIssueUpdate(
    ctx,
    access,
    { issueId: issue.id, patch },
    operationMeta(access, input.operationId),
    { take: true },
  );
  return { taken: true };
}

export async function requireReadableTeam(ctx: ReadCtx, access: Access, teamId: string) {
  const team = await loadTeam(ctx, access, teamId);
  if (!canRead(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No read access to this team");
  }
  return team;
}

export async function listTeamIssues(
  ctx: ReadCtx,
  access: Access,
  input: { teamId: string; includeArchived?: boolean },
): Promise<IssueView[]> {
  const team = await requireReadableTeam(ctx, access, input.teamId);
  const workspace = await workspaceOf(ctx, access);
  const rows =
    input.includeArchived === true
      ? await ctx.db
          .query("issues")
          .withIndex("by_ws_team_sort", (q) =>
            q.eq("workspaceId", access.workspaceId).eq("teamId", team.id),
          )
          .collect()
      : await ctx.db
          .query("issues")
          .withIndex("by_ws_team_archived_sort_id", (q) =>
            q
              .eq("workspaceId", access.workspaceId)
              .eq("teamId", team.id)
              .eq("archivedAt", undefined),
          )
          .collect();
  return rows.sort(bySortKey).map((row) => toIssueView(row, workspace.issuePrefix));
}

export async function getIssueByKey(
  ctx: ReadCtx,
  access: Access,
  input: { key: string },
): Promise<IssueView | null> {
  const parsed = parseIssueKey(input.key);
  if (parsed === null) return null;
  const workspace = await workspaceOf(ctx, access);
  if (
    parsed.prefix !== workspace.issuePrefix &&
    !workspace.previousPrefixes.includes(parsed.prefix)
  ) {
    return null;
  }
  const row = await ctx.db
    .query("issues")
    .withIndex("by_ws_number", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("number", parsed.number),
    )
    .first();
  return row === null ? null : toIssueView(row, workspace.issuePrefix);
}

/**
 * The issue's history, newest revision first. `sinceRev` keeps only operations after that revision
 * (the agent's `issues.activity`), and `limit` caps the entries (200 by default).
 */
export async function listIssueActivity(
  ctx: ReadCtx,
  access: Access,
  input: { issueId: string; sinceRev?: number; limit?: number },
) {
  const issue = await loadIssue(ctx, access, input.issueId);
  const limit = input.limit ?? ACTIVITY_LIMIT;
  // One bounded read per history kind: the newest `limit` entries are among the newest `limit`
  // of each kind, and body and comment saves (`pointer`) are never read.
  const perKind = await Promise.all(
    ACTIVITY_KINDS.map((kind) =>
      ctx.sys.db
        .query("operations")
        .withIndex("by_ws_root_kind_rev", (q) => {
          const ofKind = q
            .eq("workspaceId", access.workspaceId)
            .eq("rootId", issue.id)
            .eq("rootKind", "issue")
            .eq("kind", kind);
          return input.sinceRev === undefined ? ofKind : ofKind.gt("rootRev", input.sinceRev);
        })
        .order("desc")
        .take(limit),
    ),
  );
  const kept = perKind
    .flat()
    // `seq` counts per scope and a move changes the scope: the issue's own `rootRev` orders history.
    .sort(
      (a, b) =>
        (b.rootRev ?? 0) - (a.rootRev ?? 0) ||
        b.createdAt - a.createdAt ||
        // The index's own last key, so the cut per kind and the merged order agree.
        b._creationTime - a._creationTime,
    )
    .slice(0, limit);

  const names = new Map<string, string>();
  const nameOf = async (actor: { kind: string; id: string }): Promise<string> => {
    if (actor.kind === "system") return "System";
    if (actor.kind !== "member") return actor.id;
    const cached = names.get(actor.id);
    if (cached !== undefined) return cached;
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", actor.id))
      .first();
    const name =
      member === null || member.status === "removed" ? "Former member" : member.displayName;
    names.set(actor.id, name);
    return name;
  };
  const result = [];
  for (const op of kept) {
    // The row of an `enter` is not history; what the move changed is its `move` summary.
    const moved = op.kind === "enter";
    result.push({
      seq: op.seq,
      rev: op.rootRev ?? 0,
      kind: moved ? "move" : op.kind,
      actor: { kind: op.actor.kind, id: op.actor.id, name: await nameOf(op.actor) },
      // An agent's operation: the delegating member, so the feed reads "agent, on behalf of Bob".
      ...(op.onBehalfOf === undefined
        ? {}
        : {
            onBehalfOf: {
              kind: op.onBehalfOf.kind,
              id: op.onBehalfOf.id,
              name: await nameOf(op.onBehalfOf),
            },
          }),
      patch: withoutBookkeeping(moved ? ((op.patch as { move?: unknown }).move ?? {}) : op.patch),
      ...(op.docRemoval === undefined ? {} : { docRemoval: publicDocRemoval(op.docRemoval) }),
      createdAt: op.createdAt,
    });
  }
  return result;
}

function withoutBookkeeping(patch: unknown): unknown {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return patch;
  const visible = { ...(patch as Record<string, unknown>) };
  delete visible.updatedBy;
  delete visible.takenAt;
  return visible;
}
