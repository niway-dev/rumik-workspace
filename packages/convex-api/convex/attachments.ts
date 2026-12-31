import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
} from "./_generated/server";
import { collectAttachmentGarbage } from "./lib/attachmentGc";
import {
  SNIFF_BYTES,
  detectFileType,
  maxBytesFor,
  tooLargeMessage,
  type AttachmentType,
} from "./lib/attachmentFiles";
import { appError } from "./lib/errors";
import { fileStorageFor } from "./lib/fileStorage";
import {
  CloudflareR2FileStorage,
  R2_KEY_PREFIX,
  isR2Key,
  maybeR2Config,
} from "./lib/r2FileStorage";
import {
  guardedAction,
  guardedInternalMutation,
  guardedInternalQuery,
  guardedMutation,
  guardedQuery,
} from "./lib/guard";
import { rootKindValidator } from "./lib/validators";
import * as model from "./model/attachments";
import { findActiveWorkspace, isPurging } from "./lib/workspaceState";

// An issue upload names the team the issue is (or will be) filed in; a doc upload names none.
const target = {
  teamId: v.optional(v.string()),
  rootKind: rootKindValidator,
  rootId: v.string(),
};
// A Convex upload names the file the POST returned and the reservation `generateUploadUrl` wrote.
const upload = { ...target, storageId: v.id("_storage"), attachmentId: v.string() };
const attachmentTypeValidator = v.union(
  v.literal("image/png"),
  v.literal("image/jpeg"),
  v.literal("image/gif"),
  v.literal("image/webp"),
  v.literal("video/mp4"),
  v.literal("video/quicktime"),
  v.literal("video/webm"),
  v.literal("application/pdf"),
);

/**
 * Step 1 of an upload: where to send the bytes, for a declared size and type. On Convex a one-time
 * URL to POST to; on R2 (`ATTACHMENT_STORE=r2`) a 5-minute signed PUT. Either way the `pending` row
 * is already written and the declared bytes are reserved on the workspace's quota (refused with
 * `QUOTA_EXCEEDED` when `STORAGE_QUOTA_ENFORCED` is `"true"` and the plan is full); the answer
 * names the row as `attachmentId`. `rootId` is the issue's id, minted when
 * the composer opened, so an image can be pasted before the issue exists; the member needs write
 * access to the issue, or to `teamId` while the issue is absent. For a doc, `rootId` is the doc and
 * there is no `teamId`: the member needs write access to it. Rate-limited per member.
 */
export const generateUploadUrl = guardedMutation({
  args: {
    ...target,
    // What the client declares: checked against the type's limit here, and on R2 signed into the
    // upload, so R2 refuses a body of another size, type or digest.
    size: v.number(),
    contentType: attachmentTypeValidator,
    /** Base64 SHA-256 of the file; required when the store is R2. */
    sha256: v.optional(v.string()),
    /** The file's name, kept on the row this call writes (R2); on Convex name it at `finalize`. */
    fileName: v.optional(v.string()),
  },
  handler: (ctx, args) => model.generateUploadUrl(ctx, ctx.access, args),
});

/**
 * The same checks as `checkUpload` and the writes of `commitUpload` run in internal functions that
 * rebuild the caller's guarded ctx from the identity `ctx.runQuery` keeps: an action has no database.
 */
export const checkUpload = guardedInternalQuery({
  args: upload,
  handler: (ctx, args) => model.checkUpload(ctx, ctx.access, args),
});
export const rejectUpload = guardedInternalMutation({
  args: upload,
  handler: (ctx, args) => model.rejectUpload(ctx, ctx.access, args),
});
export const commitUpload = guardedInternalMutation({
  args: { ...upload, contentType: attachmentTypeValidator, fileName: v.optional(v.string()) },
  handler: (ctx, args) => model.commitUpload(ctx, ctx.access, args),
});

const r2Upload = { ...target, attachmentId: v.string() };
export const abortUpload = guardedInternalMutation({
  args: r2Upload,
  handler: (ctx, args) => model.abortUpload(ctx, ctx.access, args),
});
export const checkR2Upload = guardedInternalQuery({
  args: r2Upload,
  handler: (ctx, args) => model.checkR2Upload(ctx, ctx.access, args),
});
export const rejectR2Upload = guardedInternalMutation({
  args: r2Upload,
  handler: (ctx, args) => model.rejectR2Upload(ctx, ctx.access, args),
});
export const commitR2Upload = guardedInternalMutation({
  args: r2Upload,
  handler: (ctx, args) => model.commitR2Upload(ctx, ctx.access, args),
});

export type FinalizeResult = { attachmentId: string; contentType: string; size: number };

const TYPE_REFUSAL =
  "Only PNG, JPEG, GIF and WebP images, MP4, MOV and WebM video, and PDF files are accepted";

const REFUSALS = {
  missing: "The uploaded file was not found",
  duplicate: "That file is already attached",
  unreserved: "This upload was not reserved or has expired. Try again",
  mismatch: "The uploaded file is larger than the one that was declared",
  full: "An issue holds at most 25 images",
  fullDoc: "A doc holds at most 25 images",
  type: TYPE_REFUSAL,
} as const;

/** `type` names the limit in a `tooLarge` message once the bytes have named one. */
const refusal = (
  reason: keyof typeof REFUSALS | "tooLarge",
  rootKind: "issue" | "doc" = "issue",
  type?: AttachmentType,
) =>
  appError(
    "VALIDATION",
    reason === "tooLarge"
      ? tooLargeMessage(type, "convex")
      : REFUSALS[reason === "full" && rootKind === "doc" ? "fullDoc" : reason],
    { field: "storageId", reason },
  );

const R2_REFUSALS = {
  missing: "The uploaded file was not found",
  duplicate: "That file is already attached",
  mismatch: "The uploaded file is not the one that was declared",
  type: TYPE_REFUSAL,
} as const;

const r2Refusal = (reason: keyof typeof R2_REFUSALS | "tooLarge", type?: AttachmentType) =>
  appError(
    "VALIDATION",
    reason === "tooLarge" ? tooLargeMessage(type, "r2") : R2_REFUSALS[reason],
    { field: "attachmentId", reason },
  );

/**
 * Step 2 of an upload, for the file the member sent. On Convex it is named by the `storageId` the
 * POST returned and the `attachmentId` `generateUploadUrl` returned: checks the stored file against
 * that reservation and fills the `pending` row in. In order: access, the reservation, the size from
 * `_storage` (it may not exceed what was reserved) and whether another row holds the file (no byte
 * is read yet), then the first bytes for the magic number (the client's type is ignored), then a
 * re-check and the update, which also settles the counter to the real size. A refused file is
 * deleted unless a row holds it, and its reservation is released. On R2 it is named by the
 * `attachmentId` alone: see `finalizeR2`.
 */
export const finalize = guardedAction({
  args: {
    ...target,
    storageId: v.optional(v.id("_storage")),
    attachmentId: v.optional(v.string()),
    /** The file's name, kept on the row this call writes (a Convex upload). */
    fileName: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<FinalizeResult> => {
    const { workspaceId } = ctx;
    const { storageId, attachmentId, fileName, ...root } = args;
    if (attachmentId === undefined) {
      throw appError("VALIDATION", "Name the upload by its attachmentId", {
        field: "attachmentId",
      });
    }
    if (storageId === undefined) return await finalizeR2(ctx, { ...root, attachmentId });
    const named = { ...root, storageId, attachmentId };
    // Every refusal releases the reservation; the file goes too unless a row holds it.
    const reject = async (
      reason: keyof typeof REFUSALS | "tooLarge",
      type?: AttachmentType,
    ): Promise<never> => {
      await ctx.runMutation(internal.attachments.rejectUpload, { workspaceId, ...named });
      throw refusal(reason, args.rootKind, type);
    };

    const check = await ctx.runQuery(internal.attachments.checkUpload, { workspaceId, ...named });
    if (check.verdict !== "ok") return await reject(check.verdict);

    const head = await uploadHead(ctx, named.storageId);
    if (head === null) return await reject("missing");
    const contentType = detectFileType(head);
    if (contentType === null) return await reject("type");
    // The limit of the type the bytes name, not the largest one `checkUpload` could use.
    if (check.size > maxBytesFor(contentType, "convex"))
      return await reject("tooLarge", contentType);

    const result = await ctx.runMutation(internal.attachments.commitUpload, {
      workspaceId,
      ...named,
      contentType,
      ...(fileName === undefined ? {} : { fileName }),
    });
    if (result.status === "refused") throw refusal(result.reason, args.rootKind, contentType);
    return {
      attachmentId: result.attachmentId,
      contentType: result.contentType,
      size: result.size,
    };
  },
});

/** The first bytes of a Convex-stored upload, through the port; `null` when the file is gone. */
const uploadHead = (ctx: ActionCtx, storageId: Id<"_storage">) =>
  fileStorageFor("convex").readPrefix(ctx, { id: "", storageId }, SNIFF_BYTES);

/**
 * `finalize` for an R2 upload. The bytes are already in the bucket (the client PUT them to the
 * signed URL), so this checks them where they are: HEAD for the size and the checksum R2 stored,
 * then a ranged GET of bytes 0 to 11 for the type. Only then is the row marked verified. A failed
 * check deletes the row, then the object, and the caller sees the reason.
 */
async function finalizeR2(
  ctx: ActionCtx & { workspaceId: string },
  args: {
    teamId?: string | undefined;
    rootKind: "issue" | "doc";
    rootId: string;
    attachmentId: string;
  },
): Promise<FinalizeResult> {
  const { workspaceId } = ctx;
  const check = await ctx.runQuery(internal.attachments.checkR2Upload, { workspaceId, ...args });
  if (check.verdict !== "ok") {
    // No file was named, so a Convex reservation under this id is one whose POST failed.
    if (check.verdict === "missing") {
      await ctx.runMutation(internal.attachments.abortUpload, { workspaceId, ...args });
    }
    throw r2Refusal(check.verdict === "duplicate" ? "duplicate" : "missing");
  }
  const { file } = check;
  // After the checks above, so a deployment with no R2 can still release a Convex reservation.
  const r2 = fileStorageFor("r2");
  const stored = { id: file.id, store: "r2" as const, key: file.key };
  const reject = async (
    reason: keyof typeof R2_REFUSALS | "tooLarge",
    type?: AttachmentType,
  ): Promise<never> => {
    const gone = await ctx.runMutation(internal.attachments.rejectR2Upload, {
      workspaceId,
      ...args,
    });
    if (gone !== null) {
      // The row is already gone; a delete that fails here is retried by the daily sweep.
      await r2.delete(ctx, stored).catch((error: unknown) => {
        console.error("attachments: could not delete a refused R2 upload", error);
      });
    }
    throw r2Refusal(reason, type);
  };

  const head = await r2.head(ctx, stored);
  if (head === null) return await reject("missing");
  if (head.size !== file.size || head.sha256 !== file.sha256) return await reject("mismatch");
  const prefix = await r2.readPrefix(ctx, stored, SNIFF_BYTES);
  if (prefix === null) return await reject("missing");
  // The ticket signed the declared type; the bytes must say the same.
  const detected = detectFileType(prefix);
  if (detected !== file.contentType) return await reject("type");
  // `generateUploadUrl` checked the declared size; the type the bytes name has the final say.
  if (head.size > maxBytesFor(detected, "r2")) return await reject("tooLarge", detected);

  const result = await ctx.runMutation(internal.attachments.commitR2Upload, {
    workspaceId,
    ...args,
  });
  if (result.status === "refused") throw r2Refusal(result.reason);
  return {
    attachmentId: result.attachmentId,
    contentType: result.contentType,
    size: result.size,
  };
}

/**
 * The signed URLs of a root's images, valid until `expiresAt` (1 to 2 hours ahead, from the server's
 * clock). `window` is `floor(now / 1 h)` on the client: only a cache key, so a held result is asked
 * for again before it expires.
 */
export const resolveUrls = guardedQuery({
  args: { rootKind: rootKindValidator, rootId: v.string(), window: v.number() },
  handler: (ctx, args) => model.resolveUrls(ctx, ctx.access, args),
});

/**
 * What the signed route needs, and nothing else: the file behind an attachment and its stored type.
 * The route has verified the signature before it asks; no caller identity exists here.
 */
export const fileForServing = internalQuery({
  args: { attachmentId: v.string() },
  handler: async (ctx, { attachmentId }) => {
    const row = await ctx.db
      .query("attachments")
      .withIndex("by_logical_id", (q) => q.eq("id", attachmentId))
      .first();
    return row === null || (await findActiveWorkspace(ctx.db, row.workspaceId)) === null
      ? null
      : {
          storageId: row.storageId,
          contentType: row.contentType,
          fileName: row.fileName,
        };
  },
});

/**
 * Attaches the images a doc's stored body names and orphans the ones it dropped, for a body that
 * was committed outside `saveBody` (a live-editing flush). System-run like `collectGarbage`: no
 * caller identity, and it reads only the doc's own body (matched by workspace and kind).
 */
export const reconcileDoc = internalMutation({
  args: { docId: v.string() },
  handler: async (ctx, { docId }): Promise<null> => {
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first();
    if (doc === null || (await isPurging(ctx.db, doc.workspaceId))) return null;
    const bodies = await ctx.db
      .query("bodies")
      .withIndex("by_root", (q) => q.eq("rootId", docId))
      .collect();
    // A logical id is unique per table only: take the body of this workspace's doc.
    const body = bodies.find(
      (row) => row.rootKind === "doc" && row.workspaceId === doc.workspaceId,
    );
    if (body === undefined) return null;
    await model.reconcileAttachments(
      ctx,
      { workspaceId: doc.workspaceId, rootId: docId },
      JSON.parse(body.contentJson) as unknown,
    );
    return null;
  },
});

/**
 * The daily cron (`crons.ts`); a full batch schedules the next pass at once. The R2 objects of the
 * rows it deleted are removed by `deleteR2Objects`, because a mutation cannot call R2.
 */
export const collectGarbage = internalMutation({
  args: { after: v.optional(v.number()), pendingAfter: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { r2Keys, ...result } = await collectAttachmentGarbage(
      ctx,
      Date.now(),
      args.after ?? 0,
      args.pendingAfter ?? 0,
    );
    if (r2Keys.length > 0) {
      await ctx.scheduler.runAfter(0, internal.attachments.deleteR2Objects, { keys: r2Keys });
    }
    if (result.more) {
      await ctx.scheduler.runAfter(0, internal.attachments.collectGarbage, {
        after: result.after,
        pendingAfter: result.pendingAfter,
      });
    }
    return { ...result, r2Objects: r2Keys.length };
  },
});

/**
 * Deletes R2 objects by key. One that fails is only logged: its row is already gone, so the daily
 * `sweepR2Objects` finds the key again and retries (R2 answers `404` for a second delete, which
 * counts as done).
 */
export const deleteR2Objects = internalAction({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }): Promise<{ deleted: number; failed: number }> => {
    if (maybeR2Config() === null) return { deleted: 0, failed: keys.length };
    const r2 = fileStorageFor("r2");
    let deleted = 0;
    for (const key of keys) {
      try {
        await r2.delete(ctx, { id: "", key });
        deleted += 1;
      } catch (error) {
        console.error(`attachments: R2 delete failed for ${key}`, error);
      }
    }
    return { deleted, failed: keys.length - deleted };
  },
});

/** Of these `files/` keys, the ones no `attachments` row holds: always safe to delete, because a row is written before its ticket is signed. */
export const keysWithoutRow = internalQuery({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }): Promise<string[]> => {
    const orphans: string[] = [];
    for (const key of keys) {
      const row = await ctx.db
        .query("attachments")
        .withIndex("by_key", (q) => q.eq("key", key))
        .first();
      if (row === null) orphans.push(key);
    }
    return orphans;
  },
});

/** One daily run lists at most this many pages (1000 keys each) before it schedules itself again. */
const SWEEP_PAGES = 20;
const SWEEP_CHUNK = 200;

/**
 * The daily sweep of `files/` keys that hold no row: an object whose row was collected but whose
 * delete failed, or one a refused upload left behind. Skipped when R2 is not configured.
 */
export const sweepR2Objects = internalAction({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ deleted: number }> => {
    if (maybeR2Config() === null) return { deleted: 0 };
    const r2 = fileStorageFor("r2");
    if (!(r2 instanceof CloudflareR2FileStorage)) return { deleted: 0 };
    let cursor = args.cursor;
    let deleted = 0;
    for (let page = 0; page < SWEEP_PAGES; page += 1) {
      const { keys, nextCursor } = await r2.listKeys(R2_KEY_PREFIX, cursor);
      for (let i = 0; i < keys.length; i += SWEEP_CHUNK) {
        const orphans = await ctx.runQuery(internal.attachments.keysWithoutRow, {
          keys: keys.slice(i, i + SWEEP_CHUNK),
        });
        for (const key of orphans) {
          // Only keys this deployment minted: anything else in the bucket is not ours to delete.
          if (!isR2Key(key)) continue;
          try {
            await r2.delete(ctx, { id: "", key });
            deleted += 1;
          } catch (error) {
            console.error(`attachments: R2 sweep delete failed for ${key}`, error);
          }
        }
      }
      if (nextCursor === null) return { deleted };
      cursor = nextCursor;
    }
    await ctx.scheduler.runAfter(0, internal.attachments.sweepR2Objects, { cursor });
    return { deleted };
  },
});
