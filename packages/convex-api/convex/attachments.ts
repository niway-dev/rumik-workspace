import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { collectAttachmentGarbage } from "./lib/attachmentGc";
import { SNIFF_BYTES, detectImageType } from "./lib/attachmentFiles";
import { appError } from "./lib/errors";
import {
  guardedAction,
  guardedInternalMutation,
  guardedInternalQuery,
  guardedMutation,
  guardedQuery,
} from "./lib/guard";
import { rootKindValidator } from "./lib/validators";
import * as model from "./model/attachments";

// An issue upload names the team the issue is (or will be) filed in; a doc upload names none.
const target = {
  teamId: v.optional(v.string()),
  rootKind: rootKindValidator,
  rootId: v.string(),
};
const upload = { ...target, storageId: v.id("_storage") };
const imageTypeValidator = v.union(
  v.literal("image/png"),
  v.literal("image/jpeg"),
  v.literal("image/gif"),
  v.literal("image/webp"),
);

/**
 * Step 1 of an upload: a one-time URL to POST the bytes to. `rootId` is the issue's id, minted when
 * the composer opened, so an image can be pasted before the issue exists; the member needs write
 * access to the issue, or to `teamId` while the issue is absent. For a doc, `rootId` is the doc and
 * there is no `teamId`: the member needs write access to it. Rate-limited per member.
 */
export const generateUploadUrl = guardedMutation({
  args: target,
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
  args: { ...upload, contentType: imageTypeValidator },
  handler: (ctx, args) => model.commitUpload(ctx, ctx.access, args),
});

export type FinalizeResult = { attachmentId: string; contentType: string; size: number };

const REFUSALS = {
  missing: "The uploaded file was not found",
  duplicate: "That file is already attached",
  tooLarge: "An image is at most 10 MB",
  full: "An issue holds at most 25 images",
  fullDoc: "A doc holds at most 25 images",
  type: "Only PNG, JPEG, GIF and WebP images are accepted",
} as const;

const refusal = (reason: keyof typeof REFUSALS, rootKind: "issue" | "doc" = "issue") =>
  appError("VALIDATION", REFUSALS[reason === "full" && rootKind === "doc" ? "fullDoc" : reason], {
    field: "storageId",
    reason,
  });

/**
 * Step 2 of an upload: checks the stored file and records it as a `pending` attachment of the
 * issue or doc. In order: access, the size from `_storage` and whether another row holds the file (no
 * byte is read yet), then the first bytes for the magic number (the client's type is ignored), then
 * a re-check and the insert. A refused file is deleted unless a row holds it.
 */
export const finalize = guardedAction({
  args: upload,
  handler: async (ctx, args): Promise<FinalizeResult> => {
    const { workspaceId } = ctx;
    const reject = async (reason: keyof typeof REFUSALS): Promise<never> => {
      if (reason !== "missing" && reason !== "duplicate") {
        await ctx.runMutation(internal.attachments.rejectUpload, { workspaceId, ...args });
      }
      throw refusal(reason, args.rootKind);
    };

    const check = await ctx.runQuery(internal.attachments.checkUpload, { workspaceId, ...args });
    if (check.verdict !== "ok") return await reject(check.verdict);

    const blob = await ctx.storage.get(args.storageId);
    if (blob === null) return await reject("missing");
    const head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
    const contentType = detectImageType(head);
    if (contentType === null) return await reject("type");

    const result = await ctx.runMutation(internal.attachments.commitUpload, {
      workspaceId,
      ...args,
      contentType,
    });
    if (result.status === "refused") throw refusal(result.reason, args.rootKind);
    return {
      attachmentId: result.attachmentId,
      contentType: result.contentType,
      size: result.size,
    };
  },
});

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
    return row === null ? null : { storageId: row.storageId, contentType: row.contentType };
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
    if (doc === null) return null;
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

/** The daily cron (`crons.ts`); a full batch schedules the next pass at once. */
export const collectGarbage = internalMutation({
  args: { after: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const result = await collectAttachmentGarbage(ctx, Date.now(), args.after ?? 0);
    if (result.more) {
      await ctx.scheduler.runAfter(0, internal.attachments.collectGarbage, { after: result.after });
    }
    return result;
  },
});
