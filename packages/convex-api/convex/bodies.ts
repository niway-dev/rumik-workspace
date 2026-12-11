import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/children";

const rootKind = v.literal("issue");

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
  },
  handler: (ctx, args) => model.saveBody(ctx, ctx.access, args),
});
