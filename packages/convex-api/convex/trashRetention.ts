import { Presence } from "@convex-dev/presence";
import { TRASH_RETENTION_DAYS } from "@rumik/domain/scope";
import type { ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader } from "convex/server";
import { v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { DataModel, Doc } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { deleteAttachmentRow } from "./lib/attachmentGc";
import { newBudget, type Budget } from "./lib/batchBudget";
import { presenceRoomId } from "./lib/docOt";
import { holdsDraftText, withoutDraftText } from "./lib/draftText";
import { appendOperationWith } from "./lib/guard";
import {
  deleteIssueDocLink,
  firstIssueDocLinkForDoc,
  firstIssueDocLinkForIssue,
} from "./lib/issueDocLinks";
import { publishUndoOf } from "./lib/publishUndo";
import {
  markPurging,
  scrubbedDocRemoval,
  scrubbedPatch,
  type PurgeableRow,
} from "./lib/trashPurge";

// See docs/features/issues.md, "Purge".

const RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const SYSTEM = { kind: "system", id: "system" } as const;
/** Items one page of the daily sweep, or of the dry run, looks at. */
const CANDIDATES_PER_PAGE = 20;
/** A purge started longer ago than this and not finished has lost its job, so the sweep restarts it. */
const STALE_PURGE_MS = 10 * 60 * 1000;
/** Live-editing documents one batch schedules for deletion. */
const EPOCHS_PER_BATCH = 50;
/** The name a closed editor draft keeps once the doc it was named after is purged. */
const UNNAMED_DRAFT = "Draft";

const presence = new Presence(components.presence);

const targetValidator = v.union(
  v.object({ table: v.literal("issues"), id: v.id("issues") }),
  v.object({ table: v.literal("docs"), id: v.id("docs") }),
);
type Target = Infer<typeof targetValidator>;

/**
 * Where a purge goes on. `drafts` and `ops` walk rows that stay, from a `_creationTime`; `ot` walks
 * epochs; `delete` needs no cursor, because what it has done is no longer there.
 */
export const positionValidator = v.object({
  phase: v.union(v.literal("drafts"), v.literal("ops"), v.literal("ot"), v.literal("delete")),
  after: v.number(),
  /** `drafts`: the draft op at `after` is finished, so it is skipped. */
  done: v.optional(v.id("changesetOps")),
  /** `drafts`: where the walk of the current draft's feed entries goes on. */
  feed: v.optional(v.number()),
  /** `delete`: the grant, lease or notification whose operations are partly emptied. */
  sibling: v.optional(v.object({ id: v.string(), after: v.number() })),
});
export type Position = Infer<typeof positionValidator>;
export const START: Position = { phase: "drafts", after: 0 };

type RootKind = "issue" | "doc";
type Root = { row: PurgeableRow; kind: RootKind };
type ChildrenOf = { row: Pick<PurgeableRow, "id" | "workspaceId">; kind: RootKind };

/**
 * One batch of one item's purge, scheduling the next while there is more. The row is read again each
 * time: a restored or already deleted item stops the chain. The first batch sets `purgingAt`, which
 * `restore*` refuses, so nothing can revive a half-purged item. The row is deleted last.
 */
export const purgeRoot = internalMutation({
  args: { target: targetValidator, position: v.optional(positionValidator) },
  handler: async (ctx, { target, position }): Promise<"done" | "more" | "skipped"> => {
    const row: PurgeableRow | null = await ctx.db.get(target.id);
    if (row === null || row.deletedAt === undefined) return "skipped";
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", row.workspaceId))
      .first();
    // The workspace purge owns these rows now: docs/features/data-export-and-deletion.md.
    if (workspace?.deletion?.purgingAt !== undefined) return "skipped";
    const root: Root = { row, kind: target.table === "issues" ? "issue" : "doc" };
    if (row.purgingAt === undefined) {
      // Keep this check: a job left by an earlier delete would purge a re-deleted item before its new
      // 30 days. See docs/features/issues.md
      if (row.deletedAt >= Date.now() - RETENTION_MS) return "skipped";
      await markPurging(ctx.db, ctx.db, row, root.kind, {
        actor: SYSTEM,
        source: "system",
        operationId: `purge:${row._id}`,
      });
    }
    const next = await purgeBatch(ctx, root, position ?? START, newBudget());
    if (next === null) return "done";
    await ctx.scheduler.runAfter(0, internal.trashRetention.purgeRoot, { target, position: next });
    return "more";
  },
});

/** Runs the phases from `position` on; returns where to go on, or `null` once the root is gone. */
export async function purgeBatch(
  ctx: MutationCtx,
  root: Root,
  position: Position,
  budget: Budget,
): Promise<Position | null> {
  const { row } = root;
  let at = position;
  if (at.phase === "drafts") {
    const left = await scrubDrafts(ctx, root, at, budget);
    if (left !== null) return left;
    at = { phase: "ops", after: 0 };
  }
  if (at.phase === "ops") {
    const left = await scrubOperations(ctx, row.workspaceId, row.id, root.kind, at.after, budget);
    if (left !== null) return { phase: "ops", after: left };
    at = { phase: "ot", after: 0 };
  }
  if (at.phase === "ot") {
    if (root.kind === "doc") {
      const { otEpoch } = row as Doc<"docs">;
      for (let epoch = at.after; epoch <= otEpoch; epoch += 1) {
        if (epoch - at.after >= EPOCHS_PER_BATCH) return { phase: "ot", after: epoch };
        await ctx.scheduler.runAfter(0, internal.docsCollab.pruneOtEpoch, {
          docId: row.id,
          otEpoch: epoch,
        });
      }
    }
    at = { phase: "delete", after: 0 };
  }
  return deleteRows(ctx, root, at, budget);
}

/**
 * Empties the text in the operations of one root from `after` on; the rows stay, because replay and
 * id-reuse checks read them. Returns where to go on, or `null` when nothing is left.
 */
async function scrubOperations(
  ctx: MutationCtx,
  workspaceId: string,
  rootId: string,
  rootKind: string,
  after: number,
  budget: Budget,
): Promise<number | null> {
  for await (const op of ctx.db
    .query("operations")
    .withIndex("by_ws_root", (q) =>
      q.eq("workspaceId", workspaceId).eq("rootId", rootId).gte("_creationTime", after),
    )) {
    budget.read(op);
    if (op.rootKind === rootKind) {
      const patch = scrubbedPatch(op.patch);
      const docRemoval = op.docRemoval === undefined ? null : scrubbedDocRemoval(op.docRemoval);
      if (patch !== null || docRemoval !== null) {
        await ctx.db.patch(op._id, {
          ...(patch === null ? {} : { patch }),
          ...(docRemoval === null ? {} : { docRemoval }),
        });
      }
    }
    if (budget.spent()) return op._creationTime;
  }
  return null;
}

/**
 * The draft ops that target the item. An open draft keeps its op (publishing it is refused); a
 * closed one loses the op's text, in the row and in the feed.
 */
async function scrubDrafts(
  ctx: MutationCtx,
  { row, kind }: Root,
  position: Position,
  budget: Budget,
): Promise<Position | null> {
  let feed = position.feed;
  for await (const draftOp of ctx.db
    .query("changesetOps")
    .withIndex("by_ws_target", (q) =>
      q
        .eq("workspaceId", row.workspaceId)
        .eq("targetId", row.id)
        .gte("_creationTime", position.after),
    )) {
    if (draftOp._id === position.done) continue;
    budget.read(draftOp);
    const changeset = await ctx.db
      .query("changesets")
      .withIndex("by_logical_id", (q) => q.eq("id", draftOp.changesetId))
      .filter((q) => q.eq(q.field("scopeKey"), draftOp.scopeKey))
      .first();
    if (changeset !== null) budget.read(changeset);
    if (draftOp.targetKind === kind && changeset !== null && changeset.status !== "open") {
      const left = await scrubClosedDraft(ctx, changeset, draftOp, feed ?? 0, budget);
      if (left !== null) return { phase: "drafts", after: draftOp._creationTime, feed: left };
    }
    feed = undefined;
    if (budget.spent()) {
      return { phase: "drafts", after: draftOp._creationTime, done: draftOp._id };
    }
  }
  return null;
}

async function scrubClosedDraft(
  ctx: MutationCtx,
  changeset: Doc<"changesets">,
  draftOp: Doc<"changesetOps">,
  from: number,
  budget: Budget,
): Promise<number | null> {
  // See docs/features/issues.md
  const namedAfterDoc =
    changeset.source === "app" &&
    changeset.createdBy.kind === "member" &&
    changeset.opCount === 1 &&
    draftOp.opType === "update" &&
    draftOp.targetKind === "doc";

  for await (const entry of ctx.db
    .query("operations")
    .withIndex("by_ws_root", (q) =>
      q
        .eq("workspaceId", changeset.workspaceId)
        .eq("rootId", changeset.id)
        .gte("_creationTime", from),
    )
    .filter((q) => q.eq(q.field("scopeKey"), changeset.scopeKey))) {
    budget.read(entry);
    if (entry.rootKind === "changeset") {
      if (entry.entityId === draftOp.id && holdsDraftText(entry.patch)) {
        await ctx.db.patch(entry._id, { patch: withoutDraftText(entry.patch) });
      } else if (namedAfterDoc && entry.entityKind === "changeset") {
        const { name } = entry.patch as { name?: unknown };
        if (typeof name === "string" && name !== UNNAMED_DRAFT) {
          await ctx.db.patch(entry._id, { patch: { ...entry.patch, name: UNNAMED_DRAFT } });
        }
      }
    }
    if (budget.spent()) return entry._creationTime;
  }

  const change = {
    source: "system",
    kind: "update",
    scopeKey: changeset.scopeKey as ScopeKey,
    rootKind: "changeset",
    rootId: changeset.id,
  } as const;
  if (Object.keys((draftOp.patch ?? {}) as object).length > 0) {
    await ctx.db.patch(draftOp._id, { patch: {} });
    await appendOperationWith(ctx.db, changeset.workspaceId, SYSTEM, {
      ...change,
      rootRev: changeset.rev,
      entityKind: "changesetOp",
      entityId: draftOp.id,
      patch: { patch: {} },
    });
  }
  if (namedAfterDoc && changeset.name !== UNNAMED_DRAFT) {
    const rev = changeset.rev + 1;
    await ctx.db.patch(changeset._id, { name: UNNAMED_DRAFT, rev, updatedAt: Date.now() });
    await appendOperationWith(ctx.db, changeset.workspaceId, SYSTEM, {
      ...change,
      rootRev: rev,
      entityKind: "changeset",
      entityId: changeset.id,
      patch: { name: UNNAMED_DRAFT },
    });
  }
  return null;
}

/**
 * Handles every row `next` still returns, one at a time, while the budget lasts; `remove` must take
 * the row out of what `next` reads. `true` once there is none left.
 */
async function drain<Row extends object>(
  budget: Budget,
  next: () => Promise<Row | null>,
  remove: (row: Row) => Promise<unknown>,
): Promise<boolean> {
  for (;;) {
    const row = await next();
    if (row === null) return true;
    if (budget.spent()) return false;
    budget.read(row);
    await remove(row);
  }
}

/**
 * Everything that is deleted or unlinked, then the root. Each batch looks at every table again, so
 * the root goes only in a transaction that found them all empty.
 */
async function deleteRows(
  ctx: MutationCtx,
  root: Root,
  position: Position,
  budget: Budget,
): Promise<Position | null> {
  const more: Position = { ...position, phase: "delete" };
  if (!(await unlinkIssues(ctx, root, budget))) return more;
  if (!(await scrubDocRemovalRecords(ctx, root, budget))) return more;
  const siblings = await removeSiblings(ctx, root, position.sibling, budget);
  if (siblings !== true) return { phase: "delete", after: 0, ...siblings };
  if (!(await removeLinks(ctx, root, budget))) return more;
  if (!(await removeChildren(ctx, root, budget))) return more;
  if (!(await removeAttachments(ctx, root, budget))) return more;
  if (root.kind === "doc") {
    await presence.removeRoom(ctx, presenceRoomId(root.row.workspaceId, root.row.id));
  }
  await ctx.db.delete(root.row._id);
  return null;
}

async function writeUnlinkedIssue(
  ctx: MutationCtx,
  issue: Doc<"issues">,
  set: Partial<Doc<"issues">>,
  patch: Record<string, unknown>,
): Promise<void> {
  // Keep this branch: an issue being purged has sent its `exit`, so unlinking it must write no
  // operation. See docs/features/issues.md
  if (issue.purgingAt !== undefined) {
    await ctx.db.patch(issue._id, set);
    return;
  }
  const rev = issue.rev + 1;
  await ctx.db.patch(issue._id, { ...set, rev, updatedAt: Date.now() });
  await appendOperationWith(ctx.db, issue.workspaceId, SYSTEM, {
    source: "system",
    kind: "update",
    scopeKey: issue.scopeKey as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch,
  });
}

/** Sub-issues lose `parentIssueId`; a purged doc leaves every issue's `specDocId` and `docIds`. */
async function unlinkIssues(ctx: MutationCtx, { row, kind }: Root, budget: Budget) {
  if (kind === "issue") {
    return drain(
      budget,
      () =>
        ctx.db
          .query("issues")
          .withIndex("by_ws_parent", (q) =>
            q.eq("workspaceId", row.workspaceId).eq("parentIssueId", row.id),
          )
          .first(),
      (issue) =>
        writeUnlinkedIssue(ctx, issue, { parentIssueId: undefined }, { parentIssueId: null }),
    );
  }
  const specDone = await drain(
    budget,
    () =>
      ctx.db
        .query("issues")
        .withIndex("by_ws_spec_doc", (q) =>
          q.eq("workspaceId", row.workspaceId).eq("specDocId", row.id),
        )
        .first(),
    (issue) => writeUnlinkedIssue(ctx, issue, { specDocId: undefined }, { specDocId: null }),
  );
  if (!specDone) return false;
  return await drain(
    budget,
    () => firstIssueDocLinkForDoc(ctx.db, row.workspaceId, row.id),
    async (link) => {
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", link.issueId))
        .first();
      if (issue !== null && issue.workspaceId === row.workspaceId) {
        budget.read(issue);
        const docIds = issue.docIds ?? [];
        if (docIds.includes(link.docId)) {
          const next = docIds.filter((id) => id !== link.docId);
          await writeUnlinkedIssue(
            ctx,
            issue,
            { docIds: next.length > 0 ? next : undefined },
            { docIds: next.length > 0 ? next : null },
          );
        }
      }
      await deleteIssueDocLink(ctx.db, link);
    },
  );
}

/**
 * Empties `docRemoval` on the issue operations that point at a purged document. Each scrubbed entry
 * drops its `docId` (the index key), so the walk always moves forward and stays within the budget.
 */
async function scrubDocRemovalRecords(
  ctx: MutationCtx,
  { row, kind }: Root,
  budget: Budget,
): Promise<boolean> {
  if (kind !== "doc") return true;
  return await drain(
    budget,
    () =>
      ctx.db
        .query("operations")
        .withIndex("by_ws_doc_removal", (q) =>
          q.eq("workspaceId", row.workspaceId).eq("docRemoval.docId", row.id),
        )
        .first(),
    async (op) => {
      if (op.docRemoval === undefined) return;
      const docRemoval = scrubbedDocRemoval(op.docRemoval);
      if (docRemoval !== null) await ctx.db.patch(op._id, { docRemoval });
    },
  );
}

type Sibling = Doc<"issueLeases"> | Doc<"notifications"> | Doc<"docGrants">;

/**
 * Grants, leases and notifications are synced roots of their own: each leaves its replicas with its
 * own `exit`, after its operations are emptied.
 */
async function removeSiblings(
  ctx: MutationCtx,
  { row: root, kind }: Root,
  resume: Position["sibling"],
  budget: Budget,
): Promise<true | { sibling?: Position["sibling"] }> {
  const { workspaceId, id } = root;
  const sources: {
    rootKind: "issueLease" | "notification" | "docGrant";
    next: () => Promise<Sibling | null>;
  }[] =
    kind === "issue"
      ? [
          {
            rootKind: "issueLease",
            next: () =>
              ctx.db
                .query("issueLeases")
                .withIndex("by_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", id))
                .first(),
          },
          {
            rootKind: "notification",
            next: () =>
              ctx.db
                .query("notifications")
                .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", id))
                .first(),
          },
        ]
      : [
          {
            rootKind: "docGrant",
            next: () =>
              ctx.db
                .query("docGrants")
                .withIndex("by_ws_doc", (q) => q.eq("workspaceId", workspaceId).eq("docId", id))
                .first(),
          },
        ];

  for (const { rootKind, next } of sources) {
    for (;;) {
      const row = await next();
      if (row === null) break;
      if (budget.spent()) return { sibling: resume };
      budget.read(row);
      const from = resume?.id === row.id ? resume.after : 0;
      const left = await scrubOperations(ctx, workspaceId, row.id, rootKind, from, budget);
      if (left !== null) return { sibling: { id: row.id, after: left } };
      if ("expireJobId" in row && row.expireJobId !== undefined) {
        const job = await ctx.db.system.get(row.expireJobId);
        if (job?.state.kind === "pending") await ctx.scheduler.cancel(row.expireJobId);
      }
      await appendOperationWith(ctx.db, workspaceId, SYSTEM, {
        operationId: `purge:${row._id}`,
        source: "system",
        kind: "exit",
        scopeKey: row.scopeKey as ScopeKey,
        fromScopeKey: row.scopeKey as ScopeKey,
        rootKind,
        rootId: row.id,
        rootRev: row.rev + 1,
        entityKind: rootKind,
        entityId: row.id,
        patch: {},
      });
      await ctx.db.delete(row._id);
    }
  }
  return true;
}

/** The doc's own links go; a link to the item keeps its text and no longer points anywhere. */
async function removeLinks(ctx: MutationCtx, { row, kind }: Root, budget: Budget) {
  if (kind === "doc") {
    const outgoing = await drain(
      budget,
      () =>
        ctx.db
          .query("docLinks")
          .withIndex("by_root", (q) => q.eq("rootId", row.id))
          .filter((q) => q.eq(q.field("workspaceId"), row.workspaceId))
          .first(),
      (link) => ctx.db.delete(link._id),
    );
    if (!outgoing) return false;
  }
  return drain(
    budget,
    () =>
      ctx.db
        .query("docLinks")
        .withIndex("by_ws_target", (q) =>
          q.eq("workspaceId", row.workspaceId).eq("targetId", row.id),
        )
        .filter((q) => q.eq(q.field("targetKind"), kind))
        .first(),
    (link) => ctx.db.patch(link._id, { targetId: undefined }),
  );
}

/**
 * Keep the workspace filter on every read: ids are client-minted and these indexes carry no
 * workspace, so another workspace's rows would be deleted. See docs/features/issues.md
 */
async function removeChildren(ctx: MutationCtx, { row, kind }: ChildrenOf, budget: Budget) {
  const { workspaceId, id } = row;
  const remove = (child: { _id: Parameters<MutationCtx["db"]["delete"]>[0] }) =>
    ctx.db.delete(child._id);

  const shared = [
    () =>
      ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", id))
        .filter((q) =>
          q.and(q.eq(q.field("workspaceId"), workspaceId), q.eq(q.field("rootKind"), kind)),
        )
        .first(),
    () =>
      ctx.db
        .query("comments")
        .withIndex("by_root_created", (q) => q.eq("rootId", id))
        .filter((q) =>
          q.and(q.eq(q.field("workspaceId"), workspaceId), q.eq(q.field("rootKind"), kind)),
        )
        .first(),
  ];
  const removeRevision = async (revision: Doc<"docRevisions">) => {
    const bodies = await ctx.db
      .query("docRevisionBodies")
      .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
      .collect();
    for (const body of bodies) {
      budget.read(body);
      await ctx.db.delete(body._id);
    }
    await ctx.db.delete(revision._id);
  };
  const nextRevision = () =>
    ctx.db
      .query("docRevisions")
      .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", id))
      .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
      .first();
  const own =
    kind === "doc"
      ? [
          () =>
            ctx.db
              .query("docRevisionBodies")
              .withIndex("by_root", (q) => q.eq("rootId", id))
              .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
              .first(),
        ]
      : [
          () =>
            ctx.db
              .query("pullRequestLinks")
              .withIndex("by_root", (q) => q.eq("rootId", id))
              .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
              .first(),
          () =>
            ctx.db
              .query("ruleEvaluationState")
              .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", id))
              .first(),
        ];
  for (const next of shared) {
    if (!(await drain(budget, next, remove))) return false;
  }
  if (kind === "doc" && !(await drain(budget, nextRevision, removeRevision))) return false;
  for (const next of own) {
    if (!(await drain(budget, next, remove))) return false;
  }
  if (kind === "issue") {
    return await drain(
      budget,
      () => firstIssueDocLinkForIssue(ctx.db, workspaceId, id),
      (row) => deleteIssueDocLink(ctx.db, row),
    );
  }

  const undo = await publishUndoOf(ctx.db, workspaceId, id);
  if (undo !== null) await dropUndo(ctx, undo);
  return drain(
    budget,
    () =>
      ctx.db
        .query("docDraftVersions")
        .withIndex("by_doc_scope", (q) => q.eq("docId", id))
        .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
        .first(),
    async (version) => {
      const bodies = await ctx.db
        .query("docDraftVersionBodies")
        .withIndex("by_version", (q) => q.eq("versionId", version.id))
        .collect();
      for (const body of bodies) {
        budget.read(body);
        await ctx.db.delete(body._id);
      }
      await ctx.db.delete(version._id);
    },
  );
}

/** Deletes the files' rows, releasing bytes and quota, and hands the R2 keys to the action. */
async function removeAttachments(ctx: MutationCtx, { row, kind }: ChildrenOf, budget: Budget) {
  const keys: string[] = [];
  const drained = await drain(
    budget,
    () =>
      ctx.db
        .query("attachments")
        .withIndex("by_root", (q) => q.eq("rootId", row.id))
        .filter((q) =>
          q.and(q.eq(q.field("workspaceId"), row.workspaceId), q.eq(q.field("rootKind"), kind)),
        )
        .first(),
    async (attachment) => {
      const key = await deleteAttachmentRow(ctx, attachment);
      if (key !== null) keys.push(key);
    },
  );
  if (keys.length > 0) {
    await ctx.scheduler.runAfter(0, internal.attachments.deleteR2Objects, { keys });
  }
  return drained;
}

export async function dropUndo(ctx: MutationCtx, undo: Doc<"docPublishUndos">): Promise<void> {
  await ctx.db.delete(undo._id);
  await ctx.scheduler.runAfter(0, internal.trashRetention.dropPublishUndo, {
    workspaceId: undo.workspaceId,
    undoId: undo.id,
  });
}

// See docs/features/docs-bank.md, "Undo publish".
export const dropPublishUndo = internalMutation({
  args: { workspaceId: v.string(), undoId: v.string() },
  handler: async (ctx, { workspaceId, undoId }): Promise<"done" | "more"> => {
    const undo = await ctx.db
      .query("docPublishUndos")
      .withIndex("by_logical_id", (q) => q.eq("id", undoId))
      .first();
    if (undo !== null) await ctx.db.delete(undo._id);
    const parked = { row: { id: undoId, workspaceId }, kind: "doc" } as const;
    const budget = newBudget();
    if (
      (await removeChildren(ctx, parked, budget)) &&
      (await removeAttachments(ctx, parked, budget))
    ) {
      return "done";
    }
    await ctx.scheduler.runAfter(0, internal.trashRetention.dropPublishUndo, {
      workspaceId,
      undoId,
    });
    return "more";
  },
});

// ---- The daily sweep and its dry run.

/** `expired`: 30 days in the Trash. `purging`: a purge that started and has not finished. */
const PASSES = [
  { table: "issues", set: "expired" },
  { table: "docs", set: "expired" },
  { table: "issues", set: "purging" },
  { table: "docs", set: "purging" },
] as const;

/**
 * Rows with no `deletedAt` or no `purgingAt` sort first in their index, so both ranges start above
 * a number: an item that is live or only archived can never match. `purgingBefore` leaves out the
 * purges that started after it.
 */
function candidates(
  db: GenericDatabaseReader<DataModel>,
  { table, set }: (typeof PASSES)[number],
  cutoff: number,
  purgingBefore?: number,
) {
  const query = db.query(table);
  if (set === "expired") {
    return query.withIndex("by_deleted", (q) => q.gt("deletedAt", 0).lt("deletedAt", cutoff));
  }
  return query.withIndex("by_purging", (q) =>
    purgingBefore === undefined
      ? q.gt("purgingAt", 0)
      : q.gt("purgingAt", 0).lt("purgingAt", purgingBefore),
  );
}

const resumeValidator = v.object({
  cutoff: v.number(),
  pass: v.number(),
  cursor: v.union(v.string(), v.null()),
});
type Resume = Infer<typeof resumeValidator>;

const nextPage = (at: Resume, page: { isDone: boolean; continueCursor: string }): Resume | null => {
  if (!page.isDone) return { ...at, cursor: page.continueCursor };
  return at.pass + 1 < PASSES.length ? { ...at, pass: at.pass + 1, cursor: null } : null;
};

/**
 * Starts a `purgeRoot` for each item past 30 days in the Trash, and again for any purge that
 * stopped half way. A purge that started in the last `STALE_PURGE_MS` is left to its own chain.
 * One page per call; it schedules the next.
 */
export const purgeExpiredTrash = internalMutation({
  args: { resume: v.optional(resumeValidator) },
  handler: async (ctx, { resume }): Promise<{ scheduled: number; more: boolean }> => {
    const at = resume ?? { cutoff: Date.now() - RETENTION_MS, pass: 0, cursor: null };
    const pass = PASSES[at.pass]!;
    // Keep this derived from `cutoff`: a bound read from the clock on each page changes the query,
    // which breaks its pagination cursor. See docs/features/issues.md
    const staleBefore = at.cutoff + RETENTION_MS - STALE_PURGE_MS;
    const page = await candidates(ctx.db, pass, at.cutoff, staleBefore).paginate({
      numItems: CANDIDATES_PER_PAGE,
      cursor: at.cursor,
    });
    let scheduled = 0;
    for (const row of page.page) {
      if (pass.set === "expired" && row.purgingAt !== undefined) continue;
      await ctx.scheduler.runAfter(0, internal.trashRetention.purgeRoot, {
        target: { table: pass.table, id: row._id } as Target,
      });
      scheduled += 1;
    }
    const next = nextPage(at, page);
    if (next !== null) {
      await ctx.scheduler.runAfter(0, internal.trashRetention.purgeExpiredTrash, { resume: next });
    }
    return { scheduled, more: next !== null };
  },
});

export type TrashTally = {
  /** Items past 30 days in the Trash. */
  issues: number;
  docs: number;
  /** "Delete now" purges not finished yet, younger than 30 days. */
  unfinished: number;
  /** The files of all of the above. */
  attachments: { rows: number; bytes: number };
};

const newTally = (): TrashTally => ({
  issues: 0,
  docs: 0,
  unfinished: 0,
  attachments: { rows: 0, bytes: 0 },
});

type CountPage = { tally: TrashTally; next: Resume | null };

/** One page of what `purgeExpiredTrash` would purge for items deleted before `cutoff`. */
export const countExpiredTrashPage = internalQuery({
  args: { at: resumeValidator },
  handler: async (ctx, { at }): Promise<CountPage> => {
    const pass = PASSES[at.pass]!;
    const page = await candidates(ctx.db, pass, at.cutoff).paginate({
      numItems: CANDIDATES_PER_PAGE,
      cursor: at.cursor,
    });
    const tally = newTally();
    for (const row of page.page) {
      if (pass.set === "purging") {
        if (row.deletedAt !== undefined && row.deletedAt < at.cutoff) continue;
        tally.unfinished += 1;
      } else {
        tally[pass.table] += 1;
      }
      const files = await ctx.db
        .query("attachments")
        .withIndex("by_root", (q) => q.eq("rootId", row.id))
        .filter((q) => q.eq(q.field("workspaceId"), row.workspaceId))
        .collect();
      for (const file of files) {
        tally.attachments.rows += 1;
        tally.attachments.bytes += file.size;
      }
    }
    return { tally, next: nextPage(at, page) };
  },
});

/** The dry run: what the next sweep would purge. It writes nothing. */
export const countExpiredTrash = internalAction({
  args: {},
  handler: async (ctx): Promise<TrashTally & { cutoff: number }> => {
    const cutoff = Date.now() - RETENTION_MS;
    const total = newTally();
    let at: Resume | null = { cutoff, pass: 0, cursor: null };
    while (at !== null) {
      const page: CountPage = await ctx.runQuery(internal.trashRetention.countExpiredTrashPage, {
        at,
      });
      total.issues += page.tally.issues;
      total.docs += page.tally.docs;
      total.unfinished += page.tally.unfinished;
      total.attachments.rows += page.tally.attachments.rows;
      total.attachments.bytes += page.tally.attachments.bytes;
      at = page.next;
    }
    return { ...total, cutoff };
  },
});
