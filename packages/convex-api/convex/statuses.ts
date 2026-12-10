import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { statusCategoryValidator } from "./lib/validators";
import * as model from "./model/statuses";

export const listStatuses = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => model.listStatuses(ctx, ctx.access, args),
});

export const createStatus = guardedMutation({
  args: {
    operationId: v.string(),
    teamId: v.string(),
    name: v.string(),
    category: statusCategoryValidator,
  },
  handler: (ctx, args) => model.createStatus(ctx, ctx.access, args),
});

export const updateStatus = guardedMutation({
  args: {
    operationId: v.string(),
    statusId: v.string(),
    name: v.optional(v.string()),
    position: v.optional(v.number()),
  },
  handler: (ctx, args) => model.updateStatus(ctx, ctx.access, args),
});
