import { v } from "convex/values";
import { query } from "./_generated/server";
import { guardedMutation, guardedQuery, identityMutation } from "./lib/guard";
import * as model from "./model/invitations";

export const createInvitation = guardedMutation({
  args: {
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member")),
    teamIds: v.array(v.string()),
  },
  handler: (ctx, args) => model.createInvitation(ctx, ctx.access, args),
});

export const listInvitations = guardedQuery({
  args: {},
  handler: (ctx) => model.listInvitations(ctx, ctx.access),
});

export const revokeInvitation = guardedMutation({
  args: { invitationId: v.string() },
  handler: (ctx, args) => model.revokeInvitation(ctx, ctx.access, args),
});

/** Public and unguarded: the caller is not a member yet (see the allowlist). */
export const previewInvitation = query({
  args: { token: v.string() },
  handler: (ctx, args) => model.previewInvitation(ctx, args),
});

export const acceptInvitation = identityMutation({
  args: { token: v.string() },
  handler: (ctx, args) => model.acceptInvitation(ctx, ctx.identity, args),
});
