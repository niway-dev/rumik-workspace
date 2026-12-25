import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { mergeIntoOtSession, wakeParkedOtSession } from "./docsCollab";
import * as model from "./model/changesets";
import * as draftVersions from "./model/draftVersions";

// `opType`, `targetKind` and `source` stay plain strings so a bad value is the app's `VALIDATION`,
// not Convex's own argument error.
const op = v.object({
  opType: v.string(),
  targetKind: v.string(),
  targetId: v.string(),
  targetScopeKey: v.string(),
  baseRev: v.optional(v.number()),
  unknownBase: v.optional(v.boolean()),
  patch: v.any(),
});

export const createChangeset = guardedMutation({
  args: {
    operationId: v.string(),
    changesetId: v.string(),
    name: v.string(),
    source: v.optional(v.string()),
  },
  handler: (ctx, args) => model.createChangeset(ctx, ctx.access, args),
});

export const appendChangesetOp = guardedMutation({
  args: { operationId: v.string(), changesetId: v.string(), op },
  handler: (ctx, args) => model.appendChangesetOp(ctx, ctx.access, args),
});

export const listMyChangesets = guardedQuery({
  args: { status: v.optional(v.string()) },
  handler: (ctx, args) => model.listMyChangesets(ctx, ctx.access, args),
});

export const getChangeset = guardedQuery({
  args: { changesetId: v.string() },
  handler: (ctx, args) => model.getChangeset(ctx, ctx.access, args),
});

export const discardChangeset = guardedMutation({
  args: {
    operationId: v.string(),
    changesetId: v.string(),
    expectedSavedAt: v.optional(v.number()),
    reason: v.optional(v.literal("published")),
  },
  handler: (ctx, args) => model.discardChangeset(ctx, ctx.access, args),
});

export const saveDocDraft = guardedMutation({
  args: {
    operationId: v.string(),
    changesetId: v.string(),
    docId: v.string(),
    baseRev: v.number(),
    contentJson: v.string(),
    baseContentJson: v.optional(v.string()),
    expectedSavedAt: v.optional(v.number()),
  },
  handler: (ctx, args) => model.saveDocDraft(ctx, ctx.access, args),
});

export const publishChangeset = guardedMutation({
  args: { operationId: v.string(), changesetId: v.string() },
  handler: (ctx, args) =>
    model.publishChangeset(ctx, ctx.access, args, {
      // A doc operation over a live editing session merges into it instead of saving a revision.
      mergeIntoOtSession: (doc, input) => mergeIntoOtSession(ctx, doc, input),
      afterArchiveDoc: (doc) => wakeParkedOtSession(ctx, doc),
    }),
});

/** The caller's safety copies of their drafts of a doc, newest first. Metadata only. */
export const listDocDraftVersions = guardedQuery({
  args: { docId: v.string(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: (ctx, args) => draftVersions.listDocDraftVersions(ctx, ctx.access, args),
});

export const getDocDraftVersion = guardedQuery({
  args: { docId: v.string(), versionId: v.string() },
  handler: (ctx, args) => draftVersions.getDocDraftVersion(ctx, ctx.access, args),
});
