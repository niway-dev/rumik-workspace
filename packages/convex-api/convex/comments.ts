import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { rootKindValidator } from "./lib/validators";
import * as model from "./model/children";

const rootKind = rootKindValidator;

export const listComments = guardedQuery({
  args: { rootKind, rootId: v.string() },
  handler: (ctx, args) => model.listComments(ctx, ctx.access, args),
});

export const addComment = guardedMutation({
  args: {
    operationId: v.string(),
    rootKind,
    rootId: v.string(),
    parentCommentId: v.optional(v.string()),
    body: v.string(),
  },
  handler: (ctx, args) => model.addComment(ctx, ctx.access, args),
});

export const editComment = guardedMutation({
  args: { operationId: v.string(), commentId: v.string(), body: v.string() },
  handler: (ctx, args) => model.editComment(ctx, ctx.access, args),
});

export const deleteComment = guardedMutation({
  args: { operationId: v.string(), commentId: v.string() },
  handler: (ctx, args) => model.deleteComment(ctx, ctx.access, args),
});
