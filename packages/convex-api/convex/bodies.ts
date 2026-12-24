import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { rootKindValidator } from "./lib/validators";
import * as model from "./model/children";

const rootKind = rootKindValidator;

export const getBody = guardedQuery({
  args: { rootKind, rootId: v.string() },
  handler: (ctx, args) => model.getBody(ctx, ctx.access, args),
});

export const saveBody = guardedMutation({
  args: {
    operationId: v.string(),
    rootKind,
    rootId: v.string(),
    baseRev: v.number(),
    content: v.any(),
    /** A member pressed Publish: required to write the body of a doc in publish mode. */
    publish: v.optional(v.boolean()),
  },
  handler: (ctx, args) => model.saveBody(ctx, ctx.access, args),
});
