import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { agentKeyScopeValidator } from "./lib/validators";
import * as model from "./model/agents";

export const createAgent = guardedMutation({
  args: { name: v.string() },
  handler: (ctx, args) => model.createAgent(ctx, ctx.access, args),
});

export const listAgents = guardedQuery({
  args: {},
  handler: (ctx) => model.listAgents(ctx, ctx.access),
});

export const listWorkspaceAgents = guardedQuery({
  args: {},
  handler: (ctx) => model.listWorkspaceAgents(ctx, ctx.access),
});

export const archiveAgent = guardedMutation({
  args: { agentId: v.string() },
  handler: (ctx, args) => model.archiveAgent(ctx, ctx.access, args),
});

export const mintAgentKey = guardedMutation({
  args: {
    agentId: v.string(),
    label: v.optional(v.string()),
    scopes: v.array(agentKeyScopeValidator),
    teamIds: v.optional(v.array(v.string())),
    personalScope: v.optional(v.boolean()),
    expiresInDays: v.optional(v.union(v.literal(30), v.literal(90), v.literal(365), v.null())),
    peopleNoticeVersion: v.optional(v.string()),
  },
  handler: (ctx, args) => model.mintAgentKey(ctx, ctx.access, args),
});

export const listAgentKeys = guardedQuery({
  args: { agentId: v.string() },
  handler: (ctx, args) => model.listAgentKeys(ctx, ctx.access, args),
});

export const revokeAgentKey = guardedMutation({
  args: { agentId: v.string(), keyId: v.string() },
  handler: (ctx, args) => model.revokeAgentKey(ctx, ctx.access, args),
});
