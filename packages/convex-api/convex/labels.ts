import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/labels";

export const listLabels = guardedQuery({
  args: {},
  handler: (ctx) => model.listLabels(ctx, ctx.access),
});

export const createLabel = guardedMutation({
  args: { operationId: v.string(), scopeKey: v.string(), name: v.string(), color: v.string() },
  handler: (ctx, args) => model.createLabel(ctx, ctx.access, args),
});

export const updateLabel = guardedMutation({
  args: {
    operationId: v.string(),
    labelId: v.string(),
    name: v.optional(v.string()),
    color: v.optional(v.string()),
  },
  handler: (ctx, args) => model.updateLabel(ctx, ctx.access, args),
});
