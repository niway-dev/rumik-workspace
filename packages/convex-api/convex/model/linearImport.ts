import { newLogicalId } from "@rumik/domain/scope";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { appError } from "../lib/errors";
import { buildGuardedCtx } from "../lib/guard";
import { saveBody, addComment, MAX_COMMENT_LENGTH } from "./children";
import { createIssue } from "./issues";
import { createLabel, listLabels } from "./labels";
import { createProject, listProjects } from "./projects";
import { createStatus, listStatuses } from "./statuses";
import { findTeamMember } from "./teams";

/**
 * The one-shot Linear importer's server half. Every write goes through the same model functions
 * the app calls (`createIssue`, `saveBody`, `addComment`, ...), under a guarded context built for a
 * real member, so scope checks, validation and the sync feed behave exactly as for a person. The
 * only raw write is the `linearImportMap` row that records Linear id to Rumik id.
 */

export type ImportKind = "status" | "label" | "project" | "issue" | "comment";
export type ImportOutcome = "created" | "existing" | "adopted";

export type ImportItem =
  | { kind: "status"; linearId: string; teamId: string; name: string; category: StatusCategory }
  | { kind: "label"; linearId: string; scopeKey: string; name: string; color: string }
  | {
      kind: "project";
      linearId: string;
      scopeKey: string;
      name: string;
      state?: ProjectState;
      leadEmail?: string;
      startDate?: string;
      targetDate?: string;
    }
  | {
      kind: "issue";
      linearId: string;
      teamId: string;
      title: string;
      statusLinearId?: string;
      priority: number;
      labelLinearIds: string[];
      assigneeEmail?: string;
      projectLinearId?: string;
      parentLinearId?: string;
      estimate?: number;
      startDate?: string;
      dueDate?: string;
      /** A ProseMirror document as JSON text, converted from Markdown by the importer script. */
      contentJson: string;
    }
  | {
      kind: "comment";
      linearId: string;
      issueLinearId: string;
      parentLinearId?: string;
      body: string;
      authorName?: string;
      authorEmail?: string;
      /** ISO 8601, as Linear returns it. */
      createdAt: string;
    };

type StatusCategory = Doc<"statuses">["category"];
type ProjectState = Doc<"projects">["state"];

export type ItemResult =
  | {
      kind: ImportKind;
      linearId: string;
      outcome: ImportOutcome;
      rumikId: string;
      /** The new issue key, for an issue. */
      key?: string;
      notes: string[];
    }
  | { kind: ImportKind; linearId: string; outcome: "failed"; error: string };

type Guarded = Awaited<ReturnType<typeof guardedFor>>;

const norm = (value: string) => value.trim().toLowerCase();

/** A guarded context for `memberId`, as if that member had called the app. */
export async function guardedFor(ctx: MutationCtx, workspaceId: string, memberId: string) {
  const member = await memberById(ctx, workspaceId, memberId);
  if (member === null || member.status !== "active") {
    throw appError("NOT_FOUND", "Acting member not found or not active");
  }
  return {
    scheduler: ctx.scheduler,
    ...(await buildGuardedCtx(
      ctx,
      { tokenIdentifier: member.userId, email: member.email, name: member.displayName },
      workspaceId,
    )),
  };
}

async function memberById(ctx: QueryCtx, workspaceId: string, memberId: string) {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  return member !== null && member.workspaceId === workspaceId ? member : null;
}

/** The active member with this email, or `null`. */
export async function activeMemberByEmail(
  ctx: QueryCtx,
  workspaceId: string,
  email: string,
): Promise<Doc<"members"> | null> {
  const active = await ctx.db
    .query("members")
    .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
    .collect();
  return active.find((member) => norm(member.email) === norm(email)) ?? null;
}

async function mappedId(g: Guarded, kind: ImportKind, linearId: string): Promise<string | null> {
  const row = await g.sys.db
    .query("linearImportMap")
    .withIndex("by_ws_kind_linear", (q) =>
      q.eq("workspaceId", g.access.workspaceId).eq("kind", kind).eq("linearId", linearId),
    )
    .first();
  return row === null ? null : row.rumikId;
}

async function remember(g: Guarded, kind: ImportKind, linearId: string, rumikId: string) {
  await g.sys.db.insert("linearImportMap", {
    workspaceId: g.access.workspaceId,
    kind,
    linearId,
    rumikId,
    createdAt: Date.now(),
  });
}

/** `2026-03-01 14:02 UTC`, or the input when it is not a date. */
export function formatImportedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const TRUNCATED = "\n\n*(Truncated on import: the Linear comment was longer than Rumik allows.)*";

/**
 * The Markdown of an imported comment: a first line saying where it came from and when it was
 * posted (Rumik stamps its own import time), naming the author when they are not a Rumik member.
 */
export function importedCommentBody(input: {
  body: string;
  authorName?: string;
  createdAt: string;
  byMember: boolean;
}): { body: string; truncated: boolean } {
  const when = formatImportedAt(input.createdAt);
  const author = input.authorName?.trim() || "an unknown Linear user";
  const head = input.byMember
    ? `*Imported from Linear. Originally posted ${when}.*`
    : `*Imported from Linear. Originally posted by ${author} on ${when}.*`;
  const full = `${head}\n\n${input.body.trim()}`;
  if (full.length <= MAX_COMMENT_LENGTH) return { body: full, truncated: false };
  return {
    body: `${full.slice(0, MAX_COMMENT_LENGTH - TRUNCATED.length)}${TRUNCATED}`,
    truncated: true,
  };
}

/** The message of a thrown error, for a per-item report. */
export function errorText(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as { code?: string; message?: string } | string;
    if (typeof data === "string") return data;
    return `${data.code ?? "ERROR"}: ${data.message ?? JSON.stringify(data)}`;
  }
  return error instanceof Error ? error.message : String(error);
}

type Imported = { outcome: ImportOutcome; rumikId: string; key?: string; notes: string[] };

/**
 * Imports one object as `actingMemberId`, once. A Linear id that already has a mapping returns
 * `existing` and writes nothing. Throws on a validation or permission failure (the caller reports
 * it per item).
 */
export async function importItem(
  ctx: MutationCtx,
  workspaceId: string,
  actingMemberId: string,
  item: ImportItem,
): Promise<ItemResult> {
  const g = await guardedFor(ctx, workspaceId, actingMemberId);
  if (!g.access.isAdmin) {
    throw appError("FORBIDDEN", "The importing member must be an owner or admin");
  }
  const known = await mappedId(g, item.kind, item.linearId);
  if (known !== null) {
    return {
      kind: item.kind,
      linearId: item.linearId,
      outcome: "existing",
      rumikId: known,
      notes: [],
    };
  }
  const done = await importNew(ctx, g, item);
  await remember(g, item.kind, item.linearId, done.rumikId);
  return {
    kind: item.kind,
    linearId: item.linearId,
    outcome: done.outcome,
    rumikId: done.rumikId,
    ...(done.key === undefined ? {} : { key: done.key }),
    notes: done.notes,
  };
}

async function importNew(ctx: MutationCtx, g: Guarded, item: ImportItem): Promise<Imported> {
  switch (item.kind) {
    case "status": {
      const existing = (await listStatuses(g, g.access, { teamId: item.teamId })).find(
        (row) => norm(row.name) === norm(item.name),
      );
      if (existing !== undefined) return { outcome: "adopted", rumikId: existing.id, notes: [] };
      const { statusId } = await createStatus(g, g.access, {
        operationId: newLogicalId(),
        teamId: item.teamId,
        name: item.name,
        category: item.category,
      });
      return { outcome: "created", rumikId: statusId, notes: [] };
    }
    case "label": {
      const existing = (await listLabels(g, g.access)).find(
        (row) => row.scopeKey === item.scopeKey && norm(row.name) === norm(item.name),
      );
      if (existing !== undefined) return { outcome: "adopted", rumikId: existing.id, notes: [] };
      const { labelId } = await createLabel(g, g.access, {
        operationId: newLogicalId(),
        scopeKey: item.scopeKey,
        name: item.name,
        color: item.color,
      });
      return { outcome: "created", rumikId: labelId, notes: [] };
    }
    case "project":
      return await importProject(ctx, g, item);
    case "issue":
      return await importIssue(ctx, g, item);
    case "comment":
      return await importComment(ctx, g, item);
  }
}

async function importProject(
  ctx: MutationCtx,
  g: Guarded,
  item: Extract<ImportItem, { kind: "project" }>,
): Promise<Imported> {
  const existing = (await listProjects(g, g.access)).find(
    (row) => row.scopeKey === item.scopeKey && norm(row.name) === norm(item.name),
  );
  if (existing !== undefined) return { outcome: "adopted", rumikId: existing.id, notes: [] };
  const notes: string[] = [];
  let leadMemberId: string | undefined;
  if (item.leadEmail !== undefined) {
    const lead = await activeMemberByEmail(ctx, g.access.workspaceId, item.leadEmail);
    if (lead === null) notes.push(`lead ${item.leadEmail} is not an active member; left empty`);
    else leadMemberId = lead.id;
  }
  const { projectId } = await createProject(g, g.access, {
    operationId: newLogicalId(),
    scopeKey: item.scopeKey,
    name: item.name,
    ...(item.state === undefined ? {} : { state: item.state }),
    ...(leadMemberId === undefined ? {} : { leadMemberId }),
    ...(item.startDate === undefined ? {} : { startDate: item.startDate }),
    ...(item.targetDate === undefined ? {} : { targetDate: item.targetDate }),
  });
  return { outcome: "created", rumikId: projectId, notes };
}

async function importIssue(
  ctx: MutationCtx,
  g: Guarded,
  item: Extract<ImportItem, { kind: "issue" }>,
): Promise<Imported> {
  const notes: string[] = [];

  let statusId: string | undefined;
  if (item.statusLinearId !== undefined) {
    statusId = (await mappedId(g, "status", item.statusLinearId)) ?? undefined;
    if (statusId === undefined) notes.push("status is not mapped; the team default was used");
  }
  const labelIds: string[] = [];
  for (const linearId of item.labelLinearIds) {
    const id = await mappedId(g, "label", linearId);
    if (id === null) notes.push(`label ${linearId} is not imported; skipped`);
    else if (!labelIds.includes(id)) labelIds.push(id);
  }
  let projectId: string | undefined;
  if (item.projectLinearId !== undefined) {
    projectId = (await mappedId(g, "project", item.projectLinearId)) ?? undefined;
    if (projectId === undefined) notes.push("project is not imported; left empty");
  }
  let parentIssueId: string | undefined;
  if (item.parentLinearId !== undefined) {
    parentIssueId = (await mappedId(g, "issue", item.parentLinearId)) ?? undefined;
    if (parentIssueId === undefined) notes.push("parent issue is not imported; left empty");
  }
  let assigneeMemberId: string | undefined;
  if (item.assigneeEmail !== undefined) {
    const member = await activeMemberByEmail(ctx, g.access.workspaceId, item.assigneeEmail);
    // An owner or admin can read every team; a plain member must belong to this one.
    const teamMember =
      member === null || member.role !== "member"
        ? null
        : await findTeamMember(g, g.access, item.teamId, member.id);
    const inTeam =
      member !== null &&
      (member.role !== "member" || (teamMember !== null && teamMember.archivedAt === undefined));
    if (member === null || !inTeam) {
      notes.push(`assignee ${item.assigneeEmail} cannot be assigned in this team; left empty`);
    } else assigneeMemberId = member.id;
  }

  const issueId = newLogicalId();
  const created = await createIssue(g, g.access, {
    operationId: newLogicalId(),
    issueId,
    teamId: item.teamId,
    title: item.title,
    priority: item.priority,
    labelIds,
    ...(statusId === undefined ? {} : { statusId }),
    ...(assigneeMemberId === undefined ? {} : { assigneeMemberId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(parentIssueId === undefined ? {} : { parentIssueId }),
    ...(item.estimate === undefined ? {} : { estimate: item.estimate }),
    ...(item.startDate === undefined ? {} : { startDate: item.startDate }),
    ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
  });
  await saveBody(
    g,
    g.access,
    {
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: created.issueId,
      baseRev: 0,
      content: JSON.parse(item.contentJson) as unknown,
    },
    { skipRateLimit: true },
  );
  return { outcome: "created", rumikId: created.issueId, key: created.key, notes };
}

async function importComment(
  ctx: MutationCtx,
  g: Guarded,
  item: Extract<ImportItem, { kind: "comment" }>,
): Promise<Imported> {
  const issueId = await mappedId(g, "issue", item.issueLinearId);
  if (issueId === null) throw appError("NOT_FOUND", "The comment's issue was not imported");
  const issue = await ctx.db
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", issueId))
    .first();
  if (issue === null) throw appError("NOT_FOUND", "The imported issue no longer exists");
  if (!g.access.writableScopes.has(issue.scopeKey)) {
    throw appError("FORBIDDEN", "The importing member cannot write in this issue's team");
  }

  // A Rumik member who can write in the issue's team posts as themselves; anyone else is named in the text.
  let author: Guarded = g;
  let byMember = false;
  if (item.authorEmail !== undefined) {
    const member = await activeMemberByEmail(ctx, g.access.workspaceId, item.authorEmail);
    if (member !== null) {
      const own =
        member.id === g.access.member.id
          ? g
          : await guardedFor(ctx, g.access.workspaceId, member.id);
      if (own.access.writableScopes.has(issue.scopeKey)) {
        author = own;
        byMember = true;
      }
    }
  }
  const notes: string[] = [];
  const text = importedCommentBody({
    body: item.body,
    ...(item.authorName === undefined ? {} : { authorName: item.authorName }),
    createdAt: item.createdAt,
    byMember,
  });
  if (text.truncated) notes.push("comment was truncated");
  let parentCommentId: string | undefined;
  if (item.parentLinearId !== undefined) {
    parentCommentId = (await mappedId(g, "comment", item.parentLinearId)) ?? undefined;
    if (parentCommentId === undefined)
      notes.push("parent comment is not imported; posted at top level");
  }
  const { commentId } = await addComment(
    author,
    author.access,
    {
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      ...(parentCommentId === undefined ? {} : { parentCommentId }),
      body: text.body,
    },
    { skipRateLimit: true },
  );
  return { outcome: "created", rumikId: commentId, notes };
}
