import { getDocumentSize, type Value } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ORPHAN_TTL_MS, PENDING_TTL_MS } from "./attachmentFiles";
import { storeOf } from "./fileStorage";
import { releaseStorage } from "./storagePlans";

/** One pass looks at this many rows of each kind; a full batch schedules another pass. */
export const GC_BATCH = 100;
/** Draft text one pass reads before it leaves the rest of the pending rows to the next one. */
const DRAFT_READ_BYTES = 8 * 1024 * 1024;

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

/**
 * The daily collection of attachment garbage, and nothing else:
 * - `pending` rows created more than 24 hours ago (an abandoned modal, a draft that never synced),
 *   except one that an open draft of its uploader on the same doc names: a draft can wait for weeks
 *   before a publish claims the image;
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
  const holds = async (storageId: Id<"_storage">) =>
    (await ctx.db
      .query("attachments")
      .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
      .first()) !== null;

  const r2Keys: string[] = [];
  const deleteRow = async (row: Doc<"attachments">) => {
    await ctx.db.delete(row._id);
    // The row is gone, so its bytes leave the workspace's counter (decision 9).
    await releaseStorage(ctx.db, row.workspaceId, row.size);
    if (row.key !== undefined && storeOf(row) === "r2") {
      r2Keys.push(row.key);
      return;
    }
    const storageId = row.storageId;
    if (storageId === undefined) return;
    // The row is gone, so any row left for this file is another holder: keep the bytes then.
    if (!(await holds(storageId)) && (await ctx.db.system.get(storageId)) !== null) {
      await ctx.storage.delete(storageId);
    }
  };

  let draftBytes = 0;
  const drafts = new Map<string, string[]>();
  /** The text of the uploader's open drafts of the doc the row was uploaded to. */
  const draftsOf = async (workspaceId: string, memberId: string, docId: string) => {
    const key = `${memberId}:${docId}`;
    const known = drafts.get(key);
    if (known !== undefined) return known;
    const texts: string[] = [];
    const open = await ctx.db
      .query("changesets")
      .withIndex("by_ws_owner_status", (q) =>
        q.eq("workspaceId", workspaceId).eq("ownerMemberId", memberId).eq("status", "open"),
      )
      .collect();
    for (const changeset of open) {
      const ops = await ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_target", (q) =>
          q.eq("changesetId", changeset.id).eq("targetId", docId),
        )
        .collect();
      for (const op of ops) {
        draftBytes += getDocumentSize(op as Record<string, Value>);
        const { contentJson } = op.patch as { contentJson?: unknown };
        if (typeof contentJson === "string") texts.push(contentJson);
      }
    }
    drafts.set(key, texts);
    return texts;
  };
  const inDraft = async (row: Doc<"attachments">) => {
    if (row.rootKind !== "doc" || row.uploadedBy.kind !== "member") return false;
    const texts = await draftsOf(row.workspaceId, row.uploadedBy.id, row.rootId);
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
    if (draftBytes > DRAFT_READ_BYTES) break;
    seen += 1;
    lastPending = row.createdAt;
    if (await inDraft(row)) continue;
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

  const files = await ctx.db.system
    .query("_storage")
    .withIndex("by_creation_time", (q) =>
      q.gt("_creationTime", after).lt("_creationTime", now - PENDING_TTL_MS),
    )
    .take(GC_BATCH);
  let deletedFiles = 0;
  for (const file of files) {
    if (await holds(file._id)) continue;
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
      files.length === GC_BATCH,
    after: last === undefined ? after : last._creationTime,
    pendingAfter: lastPending,
  };
}
