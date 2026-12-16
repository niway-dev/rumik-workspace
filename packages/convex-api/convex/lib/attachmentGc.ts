import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ORPHAN_TTL_MS, PENDING_TTL_MS } from "./attachmentFiles";

/** One pass looks at this many rows of each kind; a full batch schedules another pass. */
export const GC_BATCH = 100;

export type GcResult = {
  pending: number;
  orphaned: number;
  files: number;
  more: boolean;
  after: number;
};

/**
 * The daily collection of attachment garbage, and nothing else:
 * - `pending` rows created more than 24 hours ago (an abandoned modal, a draft that never synced);
 * - `orphaned` rows orphaned more than 30 days ago (a deleted image, past its undo window);
 * - `_storage` files created more than 24 hours ago that no row holds (an upload never finalized).
 * An `attached` row is never touched. A row's file is deleted with it unless another row holds it.
 * `after` is the creation time the file scan resumes from; the result says whether to run again.
 */
export async function collectAttachmentGarbage(
  ctx: MutationCtx,
  now: number,
  after: number,
): Promise<GcResult> {
  const holds = async (storageId: Id<"_storage">) =>
    (await ctx.db
      .query("attachments")
      .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
      .first()) !== null;

  const deleteRow = async (row: Doc<"attachments">) => {
    await ctx.db.delete(row._id);
    // The row is gone, so any row left for this file is another holder: keep the bytes then.
    if (!(await holds(row.storageId)) && (await ctx.db.system.get(row.storageId)) !== null) {
      await ctx.storage.delete(row.storageId);
    }
  };

  const pending = await ctx.db
    .query("attachments")
    .withIndex("by_state_created", (q) =>
      q.eq("state", "pending").lt("createdAt", now - PENDING_TTL_MS),
    )
    .take(GC_BATCH);
  for (const row of pending) await deleteRow(row);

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
    pending: pending.length,
    orphaned: orphaned.length,
    files: deletedFiles,
    more: pending.length === GC_BATCH || orphaned.length === GC_BATCH || files.length === GC_BATCH,
    after: last === undefined ? after : last._creationTime,
  };
}
