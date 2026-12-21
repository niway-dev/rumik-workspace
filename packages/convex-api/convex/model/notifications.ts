import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { requireMemberActor } from "./access";
import { findReplay, requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";

type Notification = Doc<"notifications">;
export type NotificationKind = Notification["kind"];
export type NotificationBucket = Notification["bucket"];
export type NotificationView = Omit<Notification, "_id" | "_creationTime">;

export type NotificationEmitInput = {
  recipientMemberId: string;
  actorMemberId?: string;
  actorAgentName?: string;
  kind: NotificationKind;
  bucket: NotificationBucket;
  issueId: string;
  teamId: string;
  issueKey?: string;
  issueTitle: string;
  preview?: string;
};

/** The caller's own notification, else `NOT_FOUND`: the policy db hides another member's row. */
async function loadNotification(
  ctx: ReadCtx,
  access: Access,
  notificationId: string,
): Promise<Notification> {
  const row = await ctx.db
    .query("notifications")
    .withIndex("by_logical_id", (q) => q.eq("id", notificationId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Notification not found");
  }
  return row;
}

/**
 * Emits one notification into a recipient's `user:<memberId>` scope, or `null` when the recipient
 * is unknown, inactive or the acting member themselves. Internal helper: callers pass the member
 * view of their access (`asMemberAccess`), so a raw agent is refused first like any governance
 * operation, and the row is inserted through `ctx.sys.insertNotification` (raw db) with a `create`
 * operation on the recipient's scope.
 */
export async function emitNotification(
  ctx: WriteCtx,
  access: Access,
  input: NotificationEmitInput,
): Promise<NotificationView | null> {
  requireMemberActor(access);
  if (typeof input.recipientMemberId !== "string" || input.recipientMemberId === "") {
    throw appError("VALIDATION", "recipientMemberId is required", { field: "recipientMemberId" });
  }
  // Never notify the acting member (for an agent, its delegating member) about their own action.
  if (input.recipientMemberId === access.member.id) return null;
  if (input.actorMemberId !== undefined && input.recipientMemberId === input.actorMemberId) {
    return null;
  }
  const recipient = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", input.recipientMemberId))
    .first();
  if (
    recipient === null ||
    recipient.workspaceId !== access.workspaceId ||
    recipient.status !== "active"
  ) {
    return null;
  }
  // A member who lost access to the issue's team must not keep receiving its new titles or
  // comment previews in their own `user:` scope. Admins and owners read every team; anyone else
  // needs a live membership in that team.
  if (recipient.role !== "owner" && recipient.role !== "admin") {
    const membership = await ctx.db
      .query("teamMembers")
      .withIndex("by_ws_team_member", (q) =>
        q
          .eq("workspaceId", access.workspaceId)
          .eq("teamId", input.teamId)
          .eq("memberId", recipient.id),
      )
      .first();
    if (membership === null || membership.archivedAt !== undefined) return null;
  }

  const id = newLogicalId();
  const now = Date.now();
  const scope = scopeKey.user(input.recipientMemberId);
  const row: NotificationView = {
    id,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    recipientMemberId: input.recipientMemberId,
    ...(input.actorMemberId === undefined ? {} : { actorMemberId: input.actorMemberId }),
    ...(input.actorAgentName === undefined ? {} : { actorAgentName: input.actorAgentName }),
    kind: input.kind,
    bucket: input.bucket,
    issueId: input.issueId,
    teamId: input.teamId,
    ...(input.issueKey === undefined ? {} : { issueKey: input.issueKey }),
    issueTitle: input.issueTitle,
    ...(input.preview === undefined ? {} : { preview: input.preview }),
  };
  await ctx.sys.insertNotification(row);
  await ctx.sys.appendOperation({
    kind: "create",
    scopeKey: scope,
    rootKind: "notification",
    rootId: id,
    rootRev: 1,
    entityKind: "notification",
    entityId: id,
    patch: row,
  });
  return row;
}

export async function markRead(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; notificationId: string },
): Promise<{ rev: number }> {
  requireMemberActor(access);
  const row = await loadNotification(ctx, access, input.notificationId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "notification",
    rootId: row.id,
  });
  if (replay !== null) return { rev: row.rev };
  requireLogicalId(input.operationId, "operationId");
  if (row.archivedAt !== undefined) throw appError("CONFLICT", "The notification is archived");
  if (row.readAt !== undefined) {
    // Record the consumed operationId even for a no-op, so a retry after another device changed
    // the row replays as a no-op instead of applying the change again.
    await ctx.sys.appendOperation({
      operationId: input.operationId,
      kind: "update",
      scopeKey: row.scopeKey as `user:${string}`,
      rootKind: "notification",
      rootId: row.id,
      rootRev: row.rev,
      entityKind: "notification",
      entityId: row.id,
      patch: {},
    });
    return { rev: row.rev };
  }

  const now = Date.now();
  const rev = row.rev + 1;
  await ctx.db.patch(row._id, { readAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: row.scopeKey as `user:${string}`,
    rootKind: "notification",
    rootId: row.id,
    rootRev: rev,
    entityKind: "notification",
    entityId: row.id,
    patch: { readAt: now, updatedAt: now },
  });
  return { rev };
}

export async function markUnread(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; notificationId: string },
): Promise<{ rev: number }> {
  requireMemberActor(access);
  const row = await loadNotification(ctx, access, input.notificationId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "notification",
    rootId: row.id,
  });
  if (replay !== null) return { rev: row.rev };
  requireLogicalId(input.operationId, "operationId");
  if (row.archivedAt !== undefined) throw appError("CONFLICT", "The notification is archived");
  if (row.readAt === undefined) {
    await ctx.sys.appendOperation({
      operationId: input.operationId,
      kind: "update",
      scopeKey: row.scopeKey as `user:${string}`,
      rootKind: "notification",
      rootId: row.id,
      rootRev: row.rev,
      entityKind: "notification",
      entityId: row.id,
      patch: {},
    });
    return { rev: row.rev };
  }

  const now = Date.now();
  const rev = row.rev + 1;
  await ctx.db.patch(row._id, { readAt: undefined, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: row.scopeKey as `user:${string}`,
    rootKind: "notification",
    rootId: row.id,
    rootRev: rev,
    entityKind: "notification",
    entityId: row.id,
    patch: { readAt: null, updatedAt: now },
  });
  return { rev };
}

export const MAX_MARK_ALL_READ_IDS = 100;
const MARK_ALL_SCAN_LIMIT = 100;

function isMarkAllReadOperation(op: { rootKind: string; entityKind: string; rootRev?: number }) {
  if (op.rootKind === "notification" && op.entityKind === "notification") return true;
  return op.rootKind === "workspace" && op.entityKind === "workspace" && op.rootRev === 0;
}

/**
 * Consumes `operationId` on a root clients already hold, so a retry replays as a no-op without a
 * hydration fetch for a row that does not exist: the first notification of the scope (at its
 * current rev, which clients skip) or, on a scope with none, the workspace row at rev 0.
 */
async function appendMarkAllReadMarker(
  ctx: WriteCtx,
  access: Access,
  scope: `user:${string}`,
  operationId: string,
): Promise<void> {
  const existing = await ctx.db
    .query("notifications")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope))
    .first();
  if (existing !== null) {
    await ctx.sys.appendOperation({
      operationId,
      kind: "update",
      scopeKey: scope,
      rootKind: "notification",
      rootId: existing.id,
      rootRev: existing.rev,
      entityKind: "notification",
      entityId: existing.id,
      patch: {},
    });
    return;
  }
  await ctx.sys.appendOperation({
    operationId,
    kind: "update",
    scopeKey: scope,
    rootKind: "workspace",
    rootId: access.workspaceId,
    rootRev: 0,
    entityKind: "workspace",
    entityId: access.workspaceId,
    patch: {},
  });
}

/**
 * Marks live unread notifications of the caller read. With `notificationIds`, the list is capped
 * at `MAX_MARK_ALL_READ_IDS` and loaded by id (the client sends chunks); without it, the scan is
 * capped at `MARK_ALL_SCAN_LIMIT` unread rows and `hasMore` says whether the caller should call
 * again. Each changed row gets its own `update` operation: the caller's `operationId` on the first
 * and `<operationId>:<id>` on the rest, so the feed records valid roots and a retry stops.
 */
export async function markAllRead(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; notificationIds?: string[] },
): Promise<{ updated: number; hasMore: boolean }> {
  requireMemberActor(access);
  const earlier = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", input.operationId))
    .first();
  if (earlier !== null) {
    if (
      earlier.workspaceId !== access.workspaceId ||
      earlier.kind !== "update" ||
      earlier.scopeKey !== scopeKey.user(access.member.id) ||
      !isMarkAllReadOperation(earlier)
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { updated: 0, hasMore: false };
  }
  requireLogicalId(input.operationId, "operationId");
  const scope = scopeKey.user(access.member.id);

  let unread: Notification[];
  let hasMore = false;
  if (input.notificationIds !== undefined) {
    if (input.notificationIds.length > MAX_MARK_ALL_READ_IDS) {
      throw appError(
        "VALIDATION",
        `notificationIds can hold at most ${MAX_MARK_ALL_READ_IDS} ids`,
        { field: "notificationIds" },
      );
    }
    const seen = new Set<string>();
    unread = [];
    for (const id of input.notificationIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const row = await ctx.db
        .query("notifications")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first();
      if (
        row !== null &&
        row.workspaceId === access.workspaceId &&
        row.scopeKey === scope &&
        row.archivedAt === undefined &&
        row.readAt === undefined
      ) {
        unread.push(row);
      }
    }
  } else {
    const candidates = await ctx.db
      .query("notifications")
      .withIndex("by_ws_scope", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope),
      )
      .filter((q) => q.eq(q.field("readAt"), undefined))
      .filter((q) => q.eq(q.field("archivedAt"), undefined))
      .take(MARK_ALL_SCAN_LIMIT + 1);
    hasMore = candidates.length > MARK_ALL_SCAN_LIMIT;
    unread = candidates
      .slice(0, MARK_ALL_SCAN_LIMIT)
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  if (unread.length === 0) {
    await appendMarkAllReadMarker(ctx, access, scope, input.operationId);
    return { updated: 0, hasMore: false };
  }
  const now = Date.now();
  for (const [index, row] of unread.entries()) {
    const rev = row.rev + 1;
    await ctx.db.patch(row._id, { readAt: now, rev, updatedAt: now });
    await ctx.sys.appendOperation({
      operationId: index === 0 ? input.operationId : `${input.operationId}:${row.id}`,
      kind: "update",
      scopeKey: row.scopeKey as `user:${string}`,
      rootKind: "notification",
      rootId: row.id,
      rootRev: rev,
      entityKind: "notification",
      entityId: row.id,
      patch: { readAt: now, updatedAt: now },
    });
  }
  return { updated: unread.length, hasMore };
}

export async function archiveNotification(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; notificationId: string },
): Promise<null> {
  requireMemberActor(access);
  const row = await loadNotification(ctx, access, input.notificationId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "notification",
    rootId: row.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (row.archivedAt !== undefined) return null;

  const now = Date.now();
  const rev = row.rev + 1;
  await ctx.db.patch(row._id, { archivedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "archive",
    scopeKey: row.scopeKey as `user:${string}`,
    rootKind: "notification",
    rootId: row.id,
    rootRev: rev,
    entityKind: "notification",
    entityId: row.id,
    patch: { archivedAt: now, updatedAt: now },
  });
  return null;
}
