import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { teamRoleValidator } from "./lib/validators";
import * as model from "./model/teams";

export const listTeams = guardedQuery({
  args: {},
  handler: (ctx) => model.listTeams(ctx, ctx.access),
});

export const createTeam = guardedMutation({
  args: { name: v.string(), key: v.string() },
  handler: (ctx, args) => model.createTeam(ctx, ctx.access, args),
});

export const updateTeam = guardedMutation({
  args: {
    teamId: v.string(),
    name: v.optional(v.string()),
    key: v.optional(v.string()),
    description: v.optional(v.string()),
    /** An IANA zone name; `null` makes the team inherit the workspace's zone. */
    timezone: v.optional(v.union(v.string(), v.null())),
  },
  handler: (ctx, args) => model.updateTeam(ctx, ctx.access, args),
});

export const listTeamMembers = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => model.listTeamMembers(ctx, ctx.access, args),
});

export const addTeamMember = guardedMutation({
  args: { teamId: v.string(), memberId: v.string(), role: v.optional(teamRoleValidator) },
  handler: (ctx, args) => model.addTeamMember(ctx, ctx.access, args),
});

export const removeTeamMember = guardedMutation({
  args: { teamId: v.string(), memberId: v.string() },
  handler: (ctx, args) => model.removeTeamMember(ctx, ctx.access, args),
});

export const setTeamMemberRole = guardedMutation({
  args: { teamId: v.string(), memberId: v.string(), role: teamRoleValidator },
  handler: (ctx, args) => model.setTeamMemberRole(ctx, ctx.access, args),
});
