import { CLOSED_DRAFT_RETENTION_MS } from "@rumik/domain/docs";
import { scopeKey } from "@rumik/domain/scope";
import { getDocumentSize, type Value } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ORPHAN_TTL_MS, PENDING_TTL_MS } from "./attachmentFiles";
import { storeOf } from "./fileStorage";
import { releaseStorage } from "./storagePlans";

/** One pass looks at this many rows of each kind; a full batch schedules another pass. */
export const GC_BATCH = 100;
/** What one pass reads to look for drafts, well under Convex's limits for one mutation. */
const DRAFT_READ_BYTES = 8 * 1024 * 1024;
const DRAFT_READ_ROWS = 2000;

export type GcResult = {
  pending: number;
  orphaned: number;
  files: number;
  /** R2 object keys of the rows deleted in this pass; the caller deletes the objects (an action). */
  r2Keys: string[];
  more: boolean;
  after: number;
  pendingAfter: number;
};

const holdsFile = async (ctx: MutationCtx, storageId: Id<"_storage">) =>
  (await ctx.db
    .query("attachments")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first()) !== null ||
  (await ctx.db
    .query("workspaceExportFiles")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first()) !== null ||
  (await ctx.db
    .query("accountExportFiles")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first()) !== null;

/** See docs/features/data-export-and-deletion.md. */
export const EXPORT_TTL_MS = 7 * 24 * 60 * 60_000;

export type ExportFile = Doc<"workspaceExportFiles"> | Doc<"accountExportFiles">;

export async function deleteExportFile(ctx: MutationCtx, file: ExportFile): Promise<void> {
  if ((await ctx.db.system.get(file.storageId)) !== null) await ctx.storage.delete(file.storageId);
  await ctx.db.delete(file._id);
}

/**
 * Deletes one attachment row and releases its bytes from the workspace's counter. A Convex row's
 * file is deleted with it unless another row holds it. An R2 row's object cannot be deleted from a
 * mutation: its key is returned for `attachments.deleteR2Objects`, else `null`.
 */
export async function deleteAttachmentRow(
  ctx: MutationCtx,
  row: Doc<"attachments">,
): Promise<string | null> {
  await ctx.db.delete(row._id);
  // The row is gone, so its bytes leave the workspace's counter (decision 9).
  await releaseStorage(ctx.db, row.workspaceId, row.size);
  const { key } = row;
  if (key !== undefined && storeOf(row) === "r2") {
    const holder = await ctx.db
      .query("attachments")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    return holder === null ? key : null;
  }
  const storageId: Id<"_storage"> | undefined = row.storageId;
  if (storageId === undefined) return null;
  // The row is gone, so any row left for this file is another holder: keep the bytes then.
  if (!(await holdsFile(ctx, storageId)) && (await ctx.db.system.get(storageId)) !== null) {
    await ctx.storage.delete(storageId);
  }
  return null;
}

/**
 * The daily collection of attachment garbage, and nothing else:
 * - `pending` rows created more than 24 hours ago (an abandoned modal, a draft that never synced),
 *   except one that a draft of its uploader on the same doc names: an open one (a draft can wait for
 *   weeks before a publish claims the image), one closed within the retention window, or a safety
 *   checkpoint. A row whose drafts are too many to read is kept too;
 * - `orphaned` rows orphaned more than 30 days ago (a deleted image, past its undo window);
 * - `_storage` files created more than 24 hours ago that no row holds (an upload never finalized).
 * An `attached` row is never touched. A Convex row's file is deleted with it unless another row
 * holds it. An R2 row's object cannot be deleted from a mutation, so its key is returned in `r2Keys`
 * and deleted by `attachments.deleteR2Objects`; one that fails is found again by the daily sweep of
 * `files/` keys that hold no row (`attachments.sweepR2Objects`).
 * `after` is the creation time the file scan resumes from, `pendingAfter` the one the pending scan
 * does (kept rows would otherwise fill every batch); the result says whether to run again.
 */
export async function collectAttachmentGarbage(
  ctx: MutationCtx,
  now: number,
  after: number,
  pendingAfter: number,
): Promise<GcResult> {
  const r2Keys: string[] = [];
  const deleteRow = async (row: Doc<"attachments">) => {
    const key = await deleteAttachmentRow(ctx, row);
    if (key !== null) r2Keys.push(key);
  };

  let draftBytes = 0;
  let draftRows = 0;
  const outOfBudget = () => draftBytes > DRAFT_READ_BYTES || draftRows > DRAFT_READ_ROWS;
  // The member's drafts that can still be recovered: the open ones and those closed recently. The
  // index ends in `updatedAt`, so the rest of the closed history is never read.
  const liveChangesets = new Map<string, string[]>();
  const liveChangesetsOf = async (workspaceId: string, memberId: string) => {
    const key = `${workspaceId}:${memberId}`;
    const known = liveChangesets.get(key);
    if (known !== undefined) return known;
    const live: string[] = [];
    for (const status of ["open", "published", "discarded"] as const) {
      const closedAfter = status === "open" ? 0 : now - CLOSED_DRAFT_RETENTION_MS;
      for await (const changeset of ctx.db
        .query("changesets")
        .withIndex("by_ws_owner_status_updated", (q) =>
          q
            .eq("workspaceId", workspaceId)
            .eq("ownerMemberId", memberId)
            .eq("status", status)
            .gt("updatedAt", closedAfter),
        )) {
        draftRows += 1;
        if (outOfBudget()) return null;
        live.push(changeset.id);
      }
    }
    liveChangesets.set(key, live);
    return live;
  };
  const drafts = new Map<string, string[]>();
  const draftsOf = async (workspaceId: string, memberId: string, docId: string) => {
    const key = `${memberId}:${docId}`;
    const known = drafts.get(key);
    if (known !== undefined) return known;
    const live = await liveChangesetsOf(workspaceId, memberId);
    if (live === null) return null;
    const texts: string[] = [];
    /** Counts a row against the budget and keeps its text; false once the budget is spent. */
    const read = (row: object, contentJson: unknown) => {
      draftBytes += getDocumentSize(row as Record<string, Value>);
      if (outOfBudget()) return false;
      if (typeof contentJson === "string") texts.push(contentJson);
      return true;
    };
    for (const changesetId of live) {
      draftRows += 1;
      if (outOfBudget()) return null;
      for await (const op of ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_target", (q) =>
          q.eq("changesetId", changesetId).eq("targetId", docId),
        )) {
        if (!read(op, (op.patch as { contentJson?: unknown }).contentJson)) return null;
      }
    }
    for await (const version of ctx.db
      .query("docDraftVersions")
      .withIndex("by_doc_scope", (q) =>
        q.eq("docId", docId).eq("scopeKey", scopeKey.user(memberId)),
      )) {
      draftRows += 1;
      if (outOfBudget()) return null;
      // A discarded row has no text of its own: its op is read above while the window lasts.
      if (version.kind !== "checkpoint") continue;
      draftRows += 1;
      const body = await ctx.db
        .query("docDraftVersionBodies")
        .withIndex("by_version", (q) => q.eq("versionId", version.id))
        .first();
      if (body !== null && !read(body, body.contentJson)) return null;
    }
    drafts.set(key, texts);
    return texts;
  };
  const inDraft = async (row: Doc<"attachments">): Promise<boolean | "unknown"> => {
    if (row.rootKind !== "doc" || row.uploadedBy.kind !== "member") return false;
    const texts = await draftsOf(row.workspaceId, row.uploadedBy.id, row.rootId);
    if (texts === null) return "unknown";
    return texts.some((text) => text.includes(`attachment:${row.id}`));
  };

  const pending = await ctx.db
    .query("attachments")
    .withIndex("by_state_created", (q) =>
      q
        .eq("state", "pending")
        .gt("createdAt", pendingAfter)
        .lt("createdAt", now - PENDING_TTL_MS),
    )
    .take(GC_BATCH);
  let seen = 0;
  let deletedPending = 0;
  let lastPending = pendingAfter;
  for (const row of pending) {
    const fullBudget = draftRows === 0;
    const named = await inDraft(row);
    // The next pass tries again with a full budget; a row that needs more than that is kept.
    if (named === "unknown" && !fullBudget) break;
    seen += 1;
    lastPending = row.createdAt;
    if (named !== false) continue;
    await deleteRow(row);
    deletedPending += 1;
  }

  const orphaned = await ctx.db
    .query("attachments")
    .withIndex("by_state_orphaned", (q) =>
      q.eq("state", "orphaned").lt("orphanedAt", now - ORPHAN_TTL_MS),
    )
    .take(GC_BATCH);
  for (const row of orphaned) await deleteRow(row);

  let moreExpired = false;
  for (const table of ["workspaceExportFiles", "accountExportFiles"] as const) {
    const expired = await ctx.db
      .query(table)
      .withIndex("by_created", (q) => q.lt("createdAt", now - EXPORT_TTL_MS))
      .take(GC_BATCH);
    for (const file of expired) await deleteExportFile(ctx, file);
    moreExpired ||= expired.length === GC_BATCH;
  }

  const files = await ctx.db.system
    .query("_storage")
    .withIndex("by_creation_time", (q) =>
      q.gt("_creationTime", after).lt("_creationTime", now - PENDING_TTL_MS),
    )
    .take(GC_BATCH);
  let deletedFiles = 0;
  for (const file of files) {
    if (await holdsFile(ctx, file._id)) continue;
    await ctx.storage.delete(file._id);
    deletedFiles += 1;
  }
  const last = files.at(-1);
  return {
    pending: deletedPending,
    orphaned: orphaned.length,
    files: deletedFiles,
    r2Keys,
    more:
      seen < pending.length ||
      pending.length === GC_BATCH ||
      orphaned.length === GC_BATCH ||
      moreExpired ||
      files.length === GC_BATCH,
    after: last === undefined ? after : last._creationTime,
    pendingAfter: lastPending,
  };
}
