import { v } from "convex/values";
import { guardedMutation, guardedQuery, identityMutation, identityQuery } from "./lib/guard";
import * as model from "./model/workspaces";

export const createWorkspace = identityMutation({
  args: {
    name: v.string(),
    slug: v.string(),
    issuePrefix: v.string(),
    timezone: v.string(),
    displayName: v.string(),
    firstTeam: v.object({ name: v.string(), key: v.string() }),
  },
  handler: (ctx, args) => model.createWorkspace(ctx, ctx.identity, args),
});

export const listMyWorkspaces = identityQuery({
  args: {},
  handler: (ctx) => model.listMyWorkspaces(ctx, ctx.identity),
});

export const getWorkspace = guardedQuery({
  args: {},
  handler: (ctx) => model.getWorkspace(ctx, ctx.access),
});

export const updateWorkspace = guardedMutation({
  args: {
    name: v.optional(v.string()),
    timezone: v.optional(v.string()),
    branchNameTemplate: v.optional(v.union(v.string(), v.null())),
    description: v.optional(v.string()),
  },
  handler: (ctx, args) => model.updateWorkspace(ctx, ctx.access, args),
});
