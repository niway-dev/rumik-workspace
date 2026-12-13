import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/views";

export const listTeamViews = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => model.listTeamViews(ctx, ctx.access, args.teamId),
});

export const createView = guardedMutation({
  args: {
    operationId: v.string(),
    viewId: v.string(),
    scopeKey: v.string(),
    name: v.string(),
    filters: v.any(),
    display: v.any(),
  },
  handler: (ctx, args) => model.createView(ctx, ctx.access, args),
});

export const updateView = guardedMutation({
  args: {
    operationId: v.string(),
    viewId: v.string(),
    name: v.optional(v.string()),
    filters: v.optional(v.any()),
    display: v.optional(v.any()),
  },
  handler: (ctx, args) => model.updateView(ctx, ctx.access, args),
});

export const archiveView = guardedMutation({
  args: { operationId: v.string(), viewId: v.string() },
  handler: (ctx, args) => model.archiveView(ctx, ctx.access, args),
});

export const moveView = guardedMutation({
  args: { operationId: v.string(), viewId: v.string(), toScopeKey: v.string() },
  handler: (ctx, args) => model.moveView(ctx, ctx.access, args),
});
