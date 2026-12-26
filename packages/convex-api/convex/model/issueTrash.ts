/**
 * Moving issues to the Trash and back, and purging them from it (`docs/features/issues.md`). Delete
 * sets `archivedAt` and `deletedAt`, so every `archivedAt` filter already hides the row; restore
 * clears both; "Delete now" sets `purgingAt`, which nothing clears.
 */
import { MAX_TRASH_BATCH, type ScopeKey } from "@rumik/domain/scope";
import { isOpenSprint } from "@rumik/domain/sprints";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { appendOperationWith, type Access } from "../lib/guard";
import { canWrite } from "../lib/policy";
import { markPurging } from "../lib/trashPurge";
import { requireMemberActor } from "./access";
import { loadIssue, operationMeta, type OperationMeta } from "./issues";
import { archiveLeaseRow, findLeaseRow } from "./leases";
import { findReplay, requireLogicalId, type WriteCtx } from "./shared";

export type TrashResult = { changed: string[]; skipped: string[] };

type BatchInput = { operationId: string; issueIds: string[] };

/** The operation id of one issue of a batch call. */
const issueOperationId = (operationId: string, issueId: string) => `${operationId}:${issueId}`;

const toResult = (issueIds: string[], changed: ReadonlySet<string>): TrashResult => ({
  changed: issueIds.filter((id) => changed.has(id)),
  skipped: issueIds.filter((id) => !changed.has(id)),
});

/**
 * Reads the whole batch before anything is written. An id of no issue of this workspace is left out;
 * an issue the caller cannot write refuses the call, one they cannot read included (hence the raw
 * scope lookup). `replayed` holds the ids an earlier run of this `operationId` changed: the batch is
 * one mutation, so one of them means the call already ran.
 */
async function loadBatch(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
  kind: "archive" | "update" | "exit",
): Promise<{ issues: Map<string, Doc<"issues">>; replayed: Set<string> }> {
  const { operationId, issueIds } = input;
  if (issueIds.length < 1 || issueIds.length > MAX_TRASH_BATCH) {
    throw appError("VALIDATION", `issueIds must hold 1 to ${MAX_TRASH_BATCH} ids`, {
      field: "issueIds",
    });
  }
  if (new Set(issueIds).size !== issueIds.length) {
    throw appError("VALIDATION", "issueIds must not repeat an id", { field: "issueIds" });
  }
  const issues = new Map<string, Doc<"issues">>();
  for (const issueId of issueIds) {
    const found = await ctx.sys.issueScope(issueId, access.workspaceId);
    if (found.kind !== "own") continue;
    if (!canWrite(access, found.scopeKey)) {
      throw appError("FORBIDDEN", "No write access to this team");
    }
    issues.set(issueId, await loadIssue(ctx, access, issueId));
  }
  const replayed = new Set<string>();
  for (const issueId of issueIds) {
    const op = await findReplay(ctx, access, issueOperationId(operationId, issueId), {
      kind,
      rootKind: "issue",
      rootId: issueId,
    });
    if (op !== null) replayed.add(issueId);
  }
  requireLogicalId(operationId, "operationId");
  return { issues, replayed };
}

/** Writes the row and its one operation: `set` is what the row gets, `patch` what the feed records. */
async function writeIssue(
  ctx: WriteCtx,
  access: Access,
  issue: Doc<"issues">,
  write: {
    kind: "archive" | "update";
    set: Partial<Doc<"issues">>;
    patch: Record<string, unknown>;
  },
  meta: OperationMeta,
  now: number,
): Promise<void> {
  const rev = issue.rev + 1;
  await ctx.db.patch(issue._id, { ...write.set, rev, updatedAt: now });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: write.kind,
    scopeKey: issue.scopeKey as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: write.patch,
  });
}

/** Moves issues to the Trash, releasing their leases. An archived issue keeps its `archivedAt`. */
export async function deleteIssues(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
): Promise<TrashResult> {
  requireMemberActor(access);
  const { issues, replayed } = await loadBatch(ctx, access, input, "archive");
  if (replayed.size > 0) return toResult(input.issueIds, replayed);

  const changed = new Set<string>();
  const now = Date.now();
  for (const issueId of input.issueIds) {
    const issue = issues.get(issueId);
    if (issue === undefined || issue.deletedAt !== undefined) continue;
    const meta = operationMeta(access, issueOperationId(input.operationId, issueId));
    const trashed = { archivedAt: issue.archivedAt ?? now, deletedAt: now };
    await writeIssue(
      ctx,
      access,
      issue,
      { kind: "archive", set: trashed, patch: trashed },
      meta,
      now,
    );
    const lease = await findLeaseRow(ctx, access, issueId);
    if (lease !== null) await archiveLeaseRow(ctx, access, lease, meta);
    changed.add(issueId);
  }
  return toResult(input.issueIds, changed);
}

/**
 * The links a restored issue drops: a sprint that is no longer open, and a parent that is gone or
 * in the Trash (a parent this same call brings back stays). The parent is read through the raw
 * database, since it may belong to a team the caller cannot read.
 */
async function staleLinks(
  ctx: WriteCtx,
  access: Access,
  issue: Doc<"issues">,
  returning: ReadonlySet<string>,
): Promise<("sprintId" | "parentIssueId")[]> {
  const stale: ("sprintId" | "parentIssueId")[] = [];
  const { sprintId, parentIssueId } = issue;
  if (sprintId !== undefined) {
    const sprint = await ctx.db
      .query("sprints")
      .withIndex("by_logical_id", (q) => q.eq("id", sprintId))
      .first();
    if (sprint === null || !isOpenSprint(sprint)) stale.push("sprintId");
  }
  if (parentIssueId !== undefined && !returning.has(parentIssueId)) {
    const parent = await ctx.sys.issueScope(parentIssueId, access.workspaceId);
    if (parent.kind !== "own" || parent.deletedAt !== undefined) stale.push("parentIssueId");
  }
  return stale;
}

/**
 * Brings issues back from the Trash or the archive. No trial quota check: its counter never goes
 * down. Sprint rules start fresh (their evaluation state is dropped); the lease stays released.
 */
export async function restoreIssues(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
): Promise<TrashResult> {
  requireMemberActor(access);
  const { issues, replayed } = await loadBatch(ctx, access, input, "update");
  if (replayed.size > 0) return toResult(input.issueIds, replayed);

  // Keep this check: a purge that started has deleted rows, so a restore would revive a partial
  // issue. See docs/features/issues.md
  if ([...issues.values()].some((issue) => issue.purgingAt !== undefined)) {
    throw appError("CONFLICT", "The issue is being deleted permanently", { reason: "purging" });
  }
  const returning = new Set(issues.keys());
  const changed = new Set<string>();
  const now = Date.now();
  for (const issueId of input.issueIds) {
    const issue = issues.get(issueId);
    if (issue === undefined) continue;
    if (issue.archivedAt === undefined && issue.deletedAt === undefined) continue;

    const set: Partial<Doc<"issues">> = { archivedAt: undefined, deletedAt: undefined };
    const patch: Record<string, unknown> = { archivedAt: null, deletedAt: null };
    for (const field of await staleLinks(ctx, access, issue, returning)) {
      set[field] = undefined;
      patch[field] = null;
    }
    const meta = operationMeta(access, issueOperationId(input.operationId, issueId));
    await writeIssue(ctx, access, issue, { kind: "update", set, patch }, meta, now);

    const states = await ctx.sys.db
      .query("ruleEvaluationState")
      .withIndex("by_ws_issue", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("issueId", issueId),
      )
      .collect();
    for (const state of states) await ctx.sys.db.delete(state._id);
    changed.add(issueId);
  }
  return toResult(input.issueIds, changed);
}

/**
 * "Delete now": purges issues from the Trash without waiting for the 30 days. A workspace admin with
 * write access to the team only. The `exit` is written here, so the issues leave every screen at
 * once; `trashRetention.purgeRoot` deletes the rest. There is no undo.
 */
export async function purgeIssues(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
): Promise<TrashResult> {
  requireMemberActor(access);
  const { issues, replayed } = await loadBatch(ctx, access, input, "exit");
  // Keep this check: `loadBatch` checks only write access, so any team writer could delete for good.
  // See docs/features/issues.md
  if (!access.isAdmin) {
    throw appError("FORBIDDEN", "Only a workspace admin can delete this permanently");
  }
  if (replayed.size > 0) return toResult(input.issueIds, replayed);
  if ([...issues.values()].some((issue) => issue.deletedAt === undefined)) {
    throw appError("CONFLICT", "Only an issue in the Trash can be deleted permanently", {
      reason: "not_deleted",
    });
  }

  const changed = new Set<string>();
  for (const issueId of input.issueIds) {
    const issue = issues.get(issueId);
    if (issue === undefined || issue.purgingAt !== undefined) continue;
    const meta = operationMeta(access, issueOperationId(input.operationId, issueId));
    await markPurging(ctx.db, ctx.sys.db, issue, "issue", meta);
    await ctx.scheduler.runAfter(0, internal.trashRetention.purgeRoot, {
      target: { table: "issues", id: issue._id },
    });
    changed.add(issueId);
  }
  return toResult(input.issueIds, changed);
}
