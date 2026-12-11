import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/joinRequests";

export const requestToJoinTeam = guardedMutation({
  args: { teamId: v.string(), message: v.optional(v.string()) },
  handler: (ctx, args) => model.requestToJoinTeam(ctx, ctx.access, args),
});

export const cancelJoinRequest = guardedMutation({
  args: { requestId: v.string() },
  handler: (ctx, args) => model.cancelJoinRequest(ctx, ctx.access, args),
});

export const listMyJoinRequests = guardedQuery({
  args: {},
  handler: (ctx) => model.listMyJoinRequests(ctx, ctx.access),
});

export const listTeamJoinRequests = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => model.listTeamJoinRequests(ctx, ctx.access, args),
});

export const decideJoinRequest = guardedMutation({
  args: { requestId: v.string(), approve: v.boolean() },
  handler: (ctx, args) => model.decideJoinRequest(ctx, ctx.access, args),
});
