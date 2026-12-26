import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { projectStateValidator } from "./lib/validators";
import * as model from "./model/projects";

export const listProjects = guardedQuery({
  args: {},
  handler: (ctx) => model.listProjects(ctx, ctx.access),
});

export const createProject = guardedMutation({
  args: {
    operationId: v.string(),
    scopeKey: v.string(),
    name: v.string(),
    state: v.optional(projectStateValidator),
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    leadMemberId: v.optional(v.string()),
    startDate: v.optional(v.string()),
    targetDate: v.optional(v.string()),
  },
  handler: (ctx, args) => model.createProject(ctx, ctx.access, args),
});

export const updateProject = guardedMutation({
  args: {
    operationId: v.string(),
    projectId: v.string(),
    name: v.optional(v.string()),
    state: v.optional(projectStateValidator),
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    leadMemberId: v.optional(v.union(v.string(), v.null())),
    startDate: v.optional(v.union(v.string(), v.null())),
    targetDate: v.optional(v.union(v.string(), v.null())),
  },
  handler: (ctx, args) => model.updateProject(ctx, ctx.access, args),
});
