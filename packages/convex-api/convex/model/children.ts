import { commentMentions, type CommentMentions } from "@rumik/domain/people";
import { newLogicalId, type Actor, type OperationSource, type ScopeKey } from "@rumik/domain/scope";
import { neutralizeMentionLabels } from "@rumik/markdown/mentions";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { formatIssueKey } from "../lib/issueKey";
import { canWrite, requireWrite } from "../lib/policy";
import { actorBucketKey, rateLimit } from "../lib/rateLimits";
import { memberByUsername } from "../lib/usernames";
import { claimAttachments, orphanUnreferenced } from "./attachments";
import { nextInlineTags, recordDocRevision, rebuildDocLinks } from "./docBodies";
import { emitNotification } from "./notifications";
import {
  asMemberAccess,
  findReplay,
  notificationActor,
  requireLogicalId,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

/** A body is refused above 512 KiB of UTF-8 JSON; the later file-storage tier takes larger ones. */
export const MAX_BODY_BYTES = 524_288;
export const MAX_COMMENT_LENGTH = 20_000;

export type CommentView = {
  id: string;
  rootId: string;
  parentCommentId?: string;
  /** `""` when `deletedAt` is set. */
  body: string;
  author: Actor;
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
};

export type BodyView = {
  id: string;
  rootId: string;
  /** The root's scope: a body has none of its own. */
  scopeKey: string;
  rev: number;
  headRev: number;
  schemaVersion: 1;
  content: unknown;
};

export type ChildRootKind = "issue" | "doc";
type RootRef = { rootKind: ChildRootKind; rootId: string };
/** Both roots carry `id`, `workspaceId`, `scopeKey` and `rev`; a child needs nothing else. */
type Root = Doc<"issues"> | Doc<"docs">;

/** What writing a body needs: the raw db and the pointer append. A scheduled job builds it without a guard. */
export type BodyWriteCtx = Pick<WriteCtx, "db"> & { sys: Pick<WriteCtx["sys"], "appendOperation"> };

const NOT_FOUND_MESSAGE = { issue: "Issue not found", doc: "Document not found" } as const;

/** The root the caller can read, or `null`: `ctx.db` hides an unreadable row (a grant counts for a doc). */
async function rootOrNull(ctx: ReadCtx, access: Access, ref: RootRef): Promise<Root | null> {
  const root =
    ref.rootKind === "doc"
      ? await ctx.db
          .query("docs")
          .withIndex("by_logical_id", (q) => q.eq("id", ref.rootId))
          .first()
      : await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", ref.rootId))
          .first();
  return root === null || root.workspaceId !== access.workspaceId ? null : root;
}

async function loadRoot(ctx: ReadCtx, access: Access, ref: RootRef): Promise<Root> {
  const root = await rootOrNull(ctx, access, ref);
  if (root === null) throw appError("NOT_FOUND", NOT_FOUND_MESSAGE[ref.rootKind]);
  return root;
}

/**
 * Write access to the root's body or comments: an issue by its team scope; a doc by its scope's rule
 * or an `edit` grant (`Sys.canWriteDoc`). A `view` grantee reads and never writes.
 */
async function canWriteRoot(
  ctx: WriteCtx,
  access: Access,
  kind: ChildRootKind,
  root: Root,
): Promise<boolean> {
  if (kind === "doc") return await ctx.sys.canWriteDoc(root.id);
  return canWrite(access, root.scopeKey);
}

async function requireRootWrite(
  ctx: WriteCtx,
  access: Access,
  kind: ChildRootKind,
  root: Root,
): Promise<void> {
  if (kind === "issue") {
    await requireWrite(access, root);
    return;
  }
  if (!(await ctx.sys.canWriteDoc(root.id))) {
    throw appError("FORBIDDEN", "No write access to this document");
  }
}

/**
 * An archived doc takes no more writes (`updateDoc`, `moveDoc`, the OT session and agents refuse it
 * too). An archived issue still takes bodies and comments; one in the Trash does not.
 */
function requireLiveRoot(kind: ChildRootKind, root: Root): void {
  if (kind === "doc" && (root as Doc<"docs">).archivedAt !== undefined) {
    throw appError("CONFLICT", "The document is archived");
  }
  if (kind === "issue" && (root as Doc<"issues">).deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
}

/**
 * The pointer operation an earlier call with this `operationId` wrote, or `null`. It runs before
 * every other check, so a replay never fails on what the first call changed. Another caller's
 * operation, another entity or another kind of operation is `CONFLICT`.
 */
/**
 * The root kind a comment write replays under. A comment that is gone (a publish deleted it, a
 * grant was revoked) has no kind: the stored pointer operation says which root it rode.
 */
async function commentRootKind(
  ctx: ReadCtx,
  comment: { rootKind: ChildRootKind } | null,
  operationId: string,
): Promise<ChildRootKind> {
  if (comment !== null) return comment.rootKind;
  const op = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  return op?.rootKind === "doc" ? "doc" : "issue";
}

async function findChildReplay(
  ctx: ReadCtx,
  access: Access,
  operationId: string,
  expected: {
    rootKind: ChildRootKind;
    entityKind: "body" | "comment";
    entityId?: string;
    rootId?: string;
  },
): Promise<Doc<"operations"> | null> {
  const op = await findReplay(ctx, access, operationId, {
    kind: "pointer",
    rootKind: expected.rootKind,
    ...(expected.rootId === undefined ? {} : { rootId: expected.rootId }),
  });
  if (op === null) return null;
  const mine = op.actor.kind === access.actor.kind && op.actor.id === access.actor.id;
  if (
    !mine ||
    op.entityKind !== expected.entityKind ||
    (expected.entityId !== undefined && op.entityId !== expected.entityId)
  ) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return op;
}

/**
 * One `pointer` operation of a child, in the root's scope. The calls spell their `rootKind` as a
 * literal because the `rootRev` static test reads it from the source.
 */
async function appendPointer(
  ctx: BodyWriteCtx,
  rootKind: ChildRootKind,
  root: Root,
  fields: {
    operationId: string;
    entityKind: "body" | "comment";
    entityId: string;
    patch: { child: "body" | "comments" };
    /** An issue create writes its body for a publish or an agent: the pointer keeps the create's source and delegator. */
    envelope?: { source: OperationSource; onBehalfOf: Actor | undefined };
  },
): Promise<{ seq: number }> {
  const scopeKey = root.scopeKey as ScopeKey;
  if (rootKind === "issue" && fields.envelope !== undefined) {
    return await ctx.sys.appendOperation({
      operationId: fields.operationId,
      kind: "pointer",
      scopeKey,
      rootKind: "issue",
      rootId: root.id,
      rootRev: root.rev,
      entityKind: fields.entityKind,
      entityId: fields.entityId,
      patch: fields.patch,
      source: fields.envelope.source,
      onBehalfOf: fields.envelope.onBehalfOf,
    });
  }
  if (rootKind === "doc") {
    return await ctx.sys.appendOperation({
      operationId: fields.operationId,
      kind: "pointer",
      scopeKey,
      rootKind: "doc",
      rootId: root.id,
      rootRev: root.rev,
      entityKind: fields.entityKind,
      entityId: fields.entityId,
      patch: fields.patch,
    });
  }
  return await ctx.sys.appendOperation({
    operationId: fields.operationId,
    kind: "pointer",
    scopeKey,
    rootKind: "issue",
    rootId: root.id,
    rootRev: root.rev,
    entityKind: fields.entityKind,
    entityId: fields.entityId,
    patch: fields.patch,
  });
}

async function bodyOf(ctx: ReadCtx, rootId: string): Promise<Doc<"bodies"> | null> {
  return await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", rootId))
    .first();
}

export async function getBody(
  ctx: ReadCtx,
  access: Access,
  input: RootRef,
): Promise<BodyView | null> {
  const root = await rootOrNull(ctx, access, input);
  if (root === null) return null;
  const body = await bodyOf(ctx, root.id);
  if (body === null) return null;
  return {
    id: body.id,
    rootId: body.rootId,
    scopeKey: root.scopeKey,
    rev: body.rev,
    headRev: body.headRev,
    schemaVersion: body.schemaVersion,
    content: JSON.parse(body.contentJson) as unknown,
  };
}

/**
 * The document as the JSON text that is stored. A Convex document nests at most 16 levels, which
 * three nested lists exceed, so the body is kept as text; the size limit counts those same bytes.
 */
export function serializeContent(content: unknown): string {
  if (
    typeof content !== "object" ||
    content === null ||
    Array.isArray(content) ||
    (content as { type?: unknown }).type !== "doc"
  ) {
    throw appError("VALIDATION", "content must be a ProseMirror document", { field: "content" });
  }
  let json: string;
  try {
    json = JSON.stringify(content);
  } catch {
    // A value JSON cannot hold (a BigInt, a cycle) is bad input, not a server error.
    throw appError("VALIDATION", "content must be plain JSON", { field: "content" });
  }
  if (new TextEncoder().encode(json).length > MAX_BODY_BYTES) {
    throw appError("VALIDATION", "The description is larger than 512 KB", { field: "content" });
  }
  return json;
}

/** A draft's description rides a changeset op on the `user:` feed, so it is capped far lower. */
export const MAX_DRAFT_DESCRIPTION_BYTES = 65_536;

/**
 * A description given as JSON text (`createIssue.descriptionJson`, a changeset `create` patch):
 * at most `maxBytes` of UTF-8, a ProseMirror document, at most `MAX_BODY_BYTES` once stored.
 * Returns the text to store. Anything else is `VALIDATION`, so nothing is written.
 */
export function parseDescriptionJson(
  text: string,
  field: string,
  maxBytes: number = MAX_BODY_BYTES,
): string {
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw appError("VALIDATION", `${field} is larger than ${maxBytes / 1024} KB`, { field });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw appError("VALIDATION", `${field} must be JSON text`, { field });
  }
  try {
    return serializeContent(parsed);
  } catch {
    throw appError("VALIDATION", `${field} must be a ProseMirror document`, { field });
  }
}

export async function requireBodySaveQuota(ctx: WriteCtx, access: Access): Promise<void> {
  const now = Date.now();
  // `rateLimits` is server only, so the bucket is written through `ctx.sys.db`.
  const limit = await rateLimit(ctx.sys, {
    name: "bodySaves",
    key: actorBucketKey(access.workspaceId, access.actor.id),
    throws: false,
  });
  if (!limit.ok) {
    throw appError("RATE_LIMITED", "Too many saves in a short time; try again later", {
      retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
    });
  }
}

/**
 * A doc in publish mode takes a body only from a member who is publishing (`publish: true`). Every
 * body write that is not live editing passes through `saveBody`, so this is the one place.
 */
function requirePublishAllowed(access: Access, doc: Doc<"docs">, publish: boolean): void {
  if (doc.editMode !== "publish") return;
  if (access.actor.kind === "agent") {
    throw appError("FORBIDDEN", "This document needs a person to publish changes", {
      reason: "PUBLISH_MODE",
    });
  }
  if (!publish) {
    throw appError("CONFLICT", "This document only changes when a person publishes", {
      reason: "PUBLISH_MODE",
    });
  }
}

export async function saveBody(
  ctx: WriteCtx,
  access: Access,
  input: RootRef & { operationId: string; baseRev: number; content: unknown; publish?: boolean },
  options: { skipRateLimit?: boolean } = {},
): Promise<{ rev: number }> {
  const replay = await findChildReplay(ctx, access, input.operationId, {
    rootKind: input.rootKind,
    entityKind: "body",
    entityId: input.rootId,
    rootId: input.rootId,
  });
  if (replay !== null) {
    const stored = await bodyOf(ctx, input.rootId);
    if (stored === null) throw appError("NOT_FOUND", NOT_FOUND_MESSAGE[input.rootKind]);
    return { rev: stored.rev };
  }
  const root = await loadRoot(ctx, access, input);
  await requireRootWrite(ctx, access, input.rootKind, root);
  requireLiveRoot(input.rootKind, root);
  requireLogicalId(input.operationId, "operationId");
  const normalizedContent = neutralizeMentionLabels(input.content);
  const contentJson = serializeContent(normalizedContent);
  if (!Number.isInteger(input.baseRev) || input.baseRev < 0) {
    throw appError("VALIDATION", "baseRev must be an integer of 0 or more", { field: "baseRev" });
  }

  if (input.rootKind === "doc") {
    requirePublishAllowed(access, root as Doc<"docs">, input.publish === true);
    const session = (root as Doc<"docs">).otSession;
    // An OT session owns the body: a stale solo client replays its unsaved text into it.
    if (session !== undefined) {
      throw appError("CONFLICT", "A live editing session owns this document", {
        reason: "OT_ACTIVE",
        otEpoch: session.epoch,
        baseBodyRev: session.baseBodyRev,
      });
    }
  }
  const existing = await bodyOf(ctx, root.id);
  const currentRev = existing?.rev ?? 0;
  if (input.baseRev !== currentRev) {
    throw appError("CONFLICT", "The description changed", { currentRev });
  }

  // Claim before committing: a refused image leaves the body and the attachment rows untouched.
  const referenced = await claimAttachments(ctx, access, input, input.content);

  if (!options.skipRateLimit) await requireBodySaveQuota(ctx, access);
  const { rev } = await commitBody(
    ctx,
    { workspaceId: access.workspaceId, actor: access.actor },
    input.rootKind,
    root,
    {
      operationId: input.operationId,
      existing,
      contentJson,
      content: normalizedContent,
      source: access.actor.kind === "agent" ? "agent" : "save",
    },
  );
  await orphanUnreferenced(
    ctx,
    { workspaceId: access.workspaceId, rootKind: input.rootKind, rootId: input.rootId },
    referenced,
  );
  return { rev };
}

/**
 * Writes one new revision of a body (`existing.rev + 1`): the `bodies` row, its pointer operation
 * and, for a doc, a `docRevisions` row and the `docLinks` the body names. The caller has checked
 * write access, the `baseRev` and, for a doc, that no OT session owns it. Shared by `saveBody` and
 * the scheduled OT materialization (`docsCollab:materializeOt`).
 */
export async function commitBody(
  ctx: BodyWriteCtx,
  who: { workspaceId: string; actor: Actor },
  rootKind: ChildRootKind,
  root: Root,
  input: {
    operationId: string;
    existing: Doc<"bodies"> | null;
    contentJson: string;
    content: unknown;
    source: "save" | "agent" | "ot_snapshot";
    /** Default true. `false` logs no pointer for an existing body: docs/features/docs-bank.md */
    advanceHead?: boolean;
    /** See `appendPointer`; set by `applyIssueCreate` only. */
    envelope?: { source: OperationSource; onBehalfOf: Actor | undefined };
    /** Default true; the OT materialization skips a revision while people are still typing. */
    recordRevision?: boolean;
    /** Default true; skipped when the caller has no policy db to resolve link targets safely. */
    rebuildLinks?: boolean;
    /**
     * Default true. A caller that goes on to write the doc row from a copy it loaded earlier (a
     * move or a publish) turns it off, because the projection bumps the row's `rev`; those
     * writers project the tags themselves in the row they write.
     */
    projectInlineTags?: boolean;
  },
): Promise<{ rev: number }> {
  const { existing, contentJson } = input;
  const rev = (existing?.rev ?? 0) + 1;
  const headRev =
    existing !== null && input.advanceHead === false
      ? existing.headRev
      : (
          await appendPointer(ctx, rootKind, root, {
            operationId: input.operationId,
            entityKind: "body",
            entityId: root.id,
            patch: { child: "body" },
            ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
          })
        ).seq;
  const now = Date.now();
  if (existing === null) {
    await ctx.db.insert("bodies", {
      id: newLogicalId(),
      workspaceId: who.workspaceId,
      rootKind,
      rootId: root.id,
      rev,
      headRev,
      schemaVersion: 1,
      contentJson,
      updatedAt: now,
      updatedBy: who.actor,
    });
  } else {
    await ctx.db.patch(existing._id, {
      rev,
      headRev,
      contentJson,
      updatedAt: now,
      updatedBy: who.actor,
    });
  }
  if (rootKind === "doc") {
    // A doc's history and wiki links ride on the body it just saved (same mutation).
    if (input.recordRevision !== false) {
      await recordDocRevision(ctx, who, root as Doc<"docs">, {
        rev,
        contentJson,
        source: input.source,
      });
    }
    if (input.rebuildLinks !== false) {
      await rebuildDocLinks(ctx, who, root as Doc<"docs">, input.content);
    }
    if (input.projectInlineTags !== false) {
      await projectInlineTags(ctx, root as Doc<"docs">, input);
    }
  }
  return { rev };
}

/** Logs the pointer that `commitBody` held back: docs/features/docs-bank.md */
export async function advanceDocHead(
  ctx: BodyWriteCtx,
  doc: Doc<"docs">,
  existing: Doc<"bodies">,
): Promise<void> {
  const { seq } = await appendPointer(ctx, "doc", doc, {
    operationId: newLogicalId(),
    entityKind: "body",
    entityId: doc.id,
    patch: { child: "body" },
  });
  await ctx.db.patch(existing._id, { headRev: seq });
}

/**
 * Keeps `docs.inlineTags` in step with the body just saved, in the same mutation. The row is
 * written (and the change put on the doc's own scope feed as an `update`, so a replica that never
 * opens the doc learns it) only when the tags changed: every patch wakes every open `getDoc`. A
 * change bumps `rev` and `updatedAt` like any other root update; an unchanged projection writes
 * nothing.
 * Readers of the row are exactly the readers of the body, and a grantee team's shell has no such
 * field. The manual `tags` are not touched.
 */
async function projectInlineTags(
  ctx: BodyWriteCtx,
  doc: Doc<"docs">,
  input: { operationId: string; content: unknown },
): Promise<void> {
  const inlineTags = nextInlineTags(doc.inlineTags, input.content);
  if (inlineTags === null) return;
  const rev = doc.rev + 1;
  // `updatedAt` rides the operation's `createdAt` into a replica (the apply rule for a root update),
  // so the row and the operation are stamped in this one mutation, where `Date.now()` is one value.
  await ctx.db.patch(doc._id, { inlineTags, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: `${input.operationId}:inline-tags`,
    kind: "update",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: { inlineTags },
  });
}

function toCommentView(row: Doc<"comments">): CommentView {
  const deleted = row.deletedAt !== undefined;
  return {
    id: row.id,
    rootId: row.rootId,
    ...(row.parentCommentId === undefined ? {} : { parentCommentId: row.parentCommentId }),
    body: deleted ? "" : row.body,
    author: row.author,
    createdAt: row.createdAt,
    ...(row.editedAt === undefined ? {} : { editedAt: row.editedAt }),
    ...(row.deletedAt === undefined ? {} : { deletedAt: row.deletedAt }),
  };
}

export async function listComments(
  ctx: ReadCtx,
  access: Access,
  input: RootRef,
): Promise<CommentView[]> {
  const root = await rootOrNull(ctx, access, input);
  if (root === null) return [];
  const rows = await ctx.db
    .query("comments")
    .withIndex("by_root_created", (q) => q.eq("rootId", root.id))
    .collect();
  return rows
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(toCommentView);
}

/** Trimmed, 1 to 20 000 characters (the JS string length). */
function validateCommentBody(value: string): string {
  const body = value.trim();
  if (body.length < 1 || body.length > MAX_COMMENT_LENGTH) {
    throw appError("VALIDATION", `body must be 1 to ${MAX_COMMENT_LENGTH} characters`, {
      field: "body",
    });
  }
  return body;
}

async function commentById(ctx: ReadCtx, commentId: string): Promise<Doc<"comments"> | null> {
  return await ctx.db
    .query("comments")
    .withIndex("by_logical_id", (q) => q.eq("id", commentId))
    .first();
}

/** The comment's pointer: no text, only the root's current rev and the child name. */
async function appendCommentPointer(
  ctx: WriteCtx,
  rootKind: ChildRootKind,
  root: Root,
  commentId: string,
  operationId: string,
): Promise<void> {
  await appendPointer(ctx, rootKind, root, {
    operationId,
    entityKind: "comment",
    entityId: commentId,
    patch: { child: "comments" },
  });
}

/** Does `body` mention `@<displayName>` at a word boundary? Case-insensitive; escaped name. */
function mentionsDisplayName(body: string, displayName: string): boolean {
  const name = displayName.trim();
  if (name === "") return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w@])@${escaped}(?=$|[^\\w])`, "i").test(body);
}

/** One-line preview of a comment, at most 160 characters. */
function commentPreview(body: string): string {
  const oneLine = body.replace(/\s+/g, " ").trim();
  return oneLine.length <= 160 ? oneLine : `${oneLine.slice(0, 157)}...`;
}

const MAX_MENTIONED = 20;

// See docs/features/inbox.md
async function mentionedMemberIds(
  ctx: ReadCtx,
  access: Access,
  mentions: CommentMentions,
): Promise<Set<string>> {
  const ids = new Set(mentions.memberIds.slice(0, MAX_MENTIONED));
  for (const username of mentions.usernames.slice(0, MAX_MENTIONED - ids.size)) {
    const member = await memberByUsername(ctx.db, access.workspaceId, username);
    if (member !== null) ids.add(member.id);
  }
  return ids;
}

async function emitCommentNotifications(
  ctx: WriteCtx,
  access: Access,
  issue: Doc<"issues">,
  body: string,
): Promise<void> {
  const mentions = commentMentions(body);
  const mentionedIds = await mentionedMemberIds(ctx, access, mentions);
  const recipients = new Set(mentionedIds);
  if (issue.assigneeMemberId !== undefined) recipients.add(issue.assigneeMemberId);
  if (issue.createdBy.kind === "member") recipients.add(issue.createdBy.id);
  recipients.delete(access.member.id);
  if (recipients.size === 0) return;

  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", access.workspaceId))
    .first();
  const issueKey =
    workspace === null ? undefined : formatIssueKey(workspace.issuePrefix, issue.number);
  const preview = commentPreview(body);
  for (const recipientId of recipients) {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", recipientId))
      .first();
    if (member === null || member.status !== "active") continue;
    const mentioned =
      mentionedIds.has(recipientId) || mentionsDisplayName(mentions.text, member.displayName);
    await emitNotification(ctx, asMemberAccess(access), {
      recipientMemberId: recipientId,
      ...notificationActor(access),
      kind: mentioned ? "mentioned" : "commented",
      bucket: mentioned ? "waiting" : "subscribed",
      issueId: issue.id,
      teamId: issue.teamId,
      ...(issueKey === undefined ? {} : { issueKey }),
      issueTitle: issue.title,
      preview,
    });
  }
}

export async function addComment(
  ctx: WriteCtx,
  access: Access,
  input: RootRef & { operationId: string; parentCommentId?: string; body: string },
  options: { skipRateLimit?: boolean } = {},
): Promise<{ commentId: string }> {
  const replay = await findChildReplay(ctx, access, input.operationId, {
    rootKind: input.rootKind,
    entityKind: "comment",
    rootId: input.rootId,
  });
  if (replay !== null) return { commentId: replay.entityId };

  const root = await loadRoot(ctx, access, input);
  await requireRootWrite(ctx, access, input.rootKind, root);
  requireLiveRoot(input.rootKind, root);
  requireLogicalId(input.operationId, "operationId");
  const body = validateCommentBody(input.body);
  if (input.parentCommentId !== undefined) {
    const parent = await commentById(ctx, input.parentCommentId);
    if (parent === null || parent.rootId !== root.id) {
      throw appError("VALIDATION", "The parent comment does not exist on this root", {
        field: "parentCommentId",
      });
    }
  }

  if (!options.skipRateLimit) {
    const now = Date.now();
    // `rateLimits` is server only, so the bucket is written through `ctx.sys.db`.
    const limit = await rateLimit(ctx.sys, {
      name: "commentCreates",
      key: actorBucketKey(access.workspaceId, access.actor.id),
      throws: false,
    });
    if (!limit.ok) {
      throw appError("RATE_LIMITED", "Too many comments in a short time; try again later", {
        retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
      });
    }
  }

  const commentId = newLogicalId();
  await appendCommentPointer(ctx, input.rootKind, root, commentId, input.operationId);
  await ctx.db.insert("comments", {
    id: commentId,
    workspaceId: access.workspaceId,
    rootKind: input.rootKind,
    rootId: root.id,
    ...(input.parentCommentId === undefined ? {} : { parentCommentId: input.parentCommentId }),
    body,
    author: access.actor,
    createdAt: Date.now(),
  });
  if (input.rootKind === "issue") {
    await emitCommentNotifications(ctx, access, root as Doc<"issues">, body);
  }
  return { commentId };
}

export async function editComment(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; commentId: string; body: string },
): Promise<null> {
  const comment = await commentById(ctx, input.commentId);
  const replay = await findChildReplay(ctx, access, input.operationId, {
    rootKind: await commentRootKind(ctx, comment, input.operationId),
    entityKind: "comment",
    entityId: input.commentId,
  });
  if (replay !== null) return null;

  if (comment === null || comment.deletedAt !== undefined) {
    throw appError("NOT_FOUND", "Comment not found");
  }
  const root = await loadRoot(ctx, access, { rootKind: comment.rootKind, rootId: comment.rootId });
  await requireRootWrite(ctx, access, comment.rootKind, root);
  requireLiveRoot(comment.rootKind, root);
  if (comment.author.kind !== access.actor.kind || comment.author.id !== access.actor.id) {
    throw appError("FORBIDDEN", "Only the author can edit a comment");
  }
  requireLogicalId(input.operationId, "operationId");
  const body = validateCommentBody(input.body);

  await appendCommentPointer(ctx, comment.rootKind, root, comment.id, input.operationId);
  await ctx.db.patch(comment._id, { body, editedAt: Date.now() });
  return null;
}

export async function deleteComment(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; commentId: string },
): Promise<null> {
  const comment = await commentById(ctx, input.commentId);
  const replay = await findChildReplay(ctx, access, input.operationId, {
    rootKind: await commentRootKind(ctx, comment, input.operationId),
    entityKind: "comment",
    entityId: input.commentId,
  });
  if (replay !== null) return null;

  if (comment === null) throw appError("NOT_FOUND", "Comment not found");
  const root = await rootOrNull(ctx, access, {
    rootKind: comment.rootKind,
    rootId: comment.rootId,
  });
  // `rootOrNull` already hides an unreadable root (a doc reached through a grant included).
  if (root === null) throw appError("NOT_FOUND", "Comment not found");
  // A second delete is a no-op: no operation, whatever the caller's role.
  if (comment.deletedAt !== undefined) return null;
  const author = comment.author.kind === access.actor.kind && comment.author.id === access.actor.id;
  if (!author || !(await canWriteRoot(ctx, access, comment.rootKind, root))) {
    throw appError("FORBIDDEN", "Only the author can delete a comment");
  }
  requireLiveRoot(comment.rootKind, root);
  requireLogicalId(input.operationId, "operationId");

  await appendCommentPointer(ctx, comment.rootKind, root, comment.id, input.operationId);
  await ctx.db.patch(comment._id, { body: "", deletedAt: Date.now() });
  return null;
}
