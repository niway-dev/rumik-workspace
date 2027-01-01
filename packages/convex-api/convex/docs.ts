import { v } from "convex/values";
import { MAX_OT_SNAPSHOT_BYTES } from "./lib/docOt";
import { docStatusValidator } from "./lib/validators";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { flushOtSession, wakeParkedOtSession } from "./docsCollab";
import * as model from "./model/docs";

const nullableString = v.optional(v.union(v.string(), v.null()));

export const createDoc = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    scopeKey: v.string(),
    folderId: v.optional(v.string()),
    title: v.string(),
    /** The doc is created with no title (the editor shows a placeholder); `title` is then ignored. */
    untitled: v.optional(v.boolean()),
    icon: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    status: v.optional(docStatusValidator),
  },
  handler: (ctx, args) => model.createDoc(ctx, ctx.access, args),
});

/** The `.md` import: one call creates the document and writes its first body, or neither. */
export const createDocWithBody = guardedMutation({
  args: {
    operationId: v.string(),
    bodyOperationId: v.string(),
    docId: v.string(),
    scopeKey: v.string(),
    folderId: v.optional(v.string()),
    title: v.string(),
    icon: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    status: v.optional(docStatusValidator),
    content: v.any(),
  },
  handler: (ctx, args) => model.createDocWithBody(ctx, ctx.access, args),
});

export const updateDoc = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    patch: v.object({
      title: v.optional(v.string()),
      icon: nullableString,
      status: v.optional(docStatusValidator),
      tags: v.optional(v.array(v.string())),
      ownerMemberId: v.optional(v.string()),
    }),
  },
  handler: (ctx, args) => model.updateDoc(ctx, ctx.access, args),
});

export const moveDoc = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    folderId: nullableString,
    toScopeKey: v.optional(v.string()),
  },
  handler: (ctx, args) =>
    model.moveDoc(ctx, ctx.access, args, {
      // A live OT session is flushed and closed before the doc changes scope.
      beforeScopeChange: () => flushOtSession(ctx, args.docId),
    }),
});

export const setDocEditMode = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    mode: v.union(v.literal("live"), v.literal("publish")),
  },
  handler: (ctx, args) =>
    model.setDocEditMode(ctx, ctx.access, args, {
      endLiveSession: () => flushOtSession(ctx, args.docId),
    }),
});

export const splitDoc = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    baseRev: v.number(),
    folderId: v.string(),
    sections: v.array(
      v.object({
        from: v.number(),
        to: v.number(),
        heading: v.string(),
        docId: v.string(),
        title: v.string(),
      }),
    ),
  },
  handler: (ctx, args) =>
    model.splitDoc(ctx, ctx.access, args, {
      endLiveSession: () => flushOtSession(ctx, args.docId, { maxBytes: MAX_OT_SNAPSHOT_BYTES }),
    }),
});

/** Moves the doc to the Trash, with the last text of a live session written into its body first. */
export const deleteDoc = guardedMutation({
  args: { operationId: v.string(), docId: v.string() },
  handler: (ctx, args) =>
    model.deleteDoc(ctx, ctx.access, args, {
      endLiveSession: () => flushOtSession(ctx, args.docId),
    }),
});

/** Brings a doc back from the Trash or the archive. */
export const restoreDoc = guardedMutation({
  args: { operationId: v.string(), docId: v.string() },
  handler: (ctx, args) => model.restoreDoc(ctx, ctx.access, args),
});

/** "Delete now": deletes a doc in the Trash for good. */
export const purgeDoc = guardedMutation({
  args: { operationId: v.string(), docId: v.string() },
  handler: (ctx, args) => model.purgeDoc(ctx, ctx.access, args),
});

export const archiveDoc = guardedMutation({
  args: { operationId: v.string(), docId: v.string() },
  handler: (ctx, args) =>
    model.archiveDoc(ctx, ctx.access, args, {
      // A parked oversized session has no scheduled job left to see `archivedAt`.
      afterArchive: (doc) => wakeParkedOtSession(ctx, doc),
    }),
});

/** A member publishes their `user:` draft to the workspace or a team: governance. */
export const publishDoc = guardedMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    toScopeKey: v.string(),
    folderId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // A live OT session is flushed into the body first (publishing starts a new `otEpoch`), but only
    // once the publish is certain: a replay of an earlier publish must not touch a newer session.
    return await model.publishDoc(ctx, ctx.access, args, {
      beforeWrite: () => flushOtSession(ctx, args.docId, { forPublish: true }),
    });
  },
});

/** The publisher takes a doc back to their private drafts: docs/features/docs-bank.md */
export const undoPublish = guardedMutation({
  args: { operationId: v.string(), docId: v.string() },
  handler: (ctx, args) =>
    model.undoPublish(ctx, ctx.access, args, {
      endLiveSession: () => flushOtSession(ctx, args.docId),
    }),
});

export const getPublishUndo = guardedQuery({
  args: { docId: v.string() },
  handler: (ctx, args) => model.getPublishUndo(ctx, ctx.access, args),
});

export const getDoc = guardedQuery({
  args: { docId: v.string() },
  handler: (ctx, args) => model.getDoc(ctx, ctx.access, args),
});

export const listDocs = guardedQuery({
  args: {
    scopeKey: v.string(),
    folderId: nullableString,
    includeArchived: v.optional(v.boolean()),
  },
  handler: (ctx, args) => model.listDocs(ctx, ctx.access, args),
});

export const listBacklinks = guardedQuery({
  args: { targetId: v.string(), cursor: nullableString },
  handler: (ctx, args) => model.listBacklinks(ctx, ctx.access, args),
});

export const listDocRevisions = guardedQuery({
  args: { docId: v.string(), cursor: nullableString },
  handler: (ctx, args) => model.listDocRevisions(ctx, ctx.access, args),
});

export const getDocRevision = guardedQuery({
  args: { docId: v.string(), revisionId: v.string() },
  handler: (ctx, args) => model.getDocRevision(ctx, ctx.access, args),
});

export const getDocBodyAt = guardedQuery({
  args: { docId: v.string(), bodyRev: v.number() },
  handler: (ctx, args) => model.getDocBodyAt(ctx, ctx.access, args),
});
