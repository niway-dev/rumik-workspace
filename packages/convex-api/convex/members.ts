import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { roleValidator } from "./lib/validators";
import * as model from "./model/members";

export const listMembers = guardedQuery({
  args: {},
  handler: (ctx) => model.listMembers(ctx, ctx.access),
});

export const updateMemberRole = guardedMutation({
  args: { memberId: v.string(), role: roleValidator },
  handler: (ctx, args) => model.updateMemberRole(ctx, ctx.access, args),
});

export const suspendMember = guardedMutation({
  args: { memberId: v.string() },
  handler: (ctx, args) => model.suspendMember(ctx, ctx.access, args),
});

export const reactivateMember = guardedMutation({
  args: { memberId: v.string() },
  handler: (ctx, args) => model.reactivateMember(ctx, ctx.access, args),
});

export const removeMember = guardedMutation({
  args: { memberId: v.string() },
  handler: (ctx, args) => model.removeMember(ctx, ctx.access, args),
});

export const setMyUsername = guardedMutation({
  args: { username: v.string() },
  handler: (ctx, args) => model.setMyUsername(ctx, ctx.access, args),
});
