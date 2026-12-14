// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { query } from "./_generated/server";
import { emailProviderSends } from "./lib/email";
import { guardedMutation, guardedQuery, identityMutation } from "./lib/guard";
import * as model from "./model/invitations";

export const createInvitation = guardedMutation({
  args: {
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member")),
    teamIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const created = await model.createInvitation(ctx, ctx.access, args);
    // Email is best effort and never part of the result: the copyable link stays the contract. A
    // deployment with `EMAIL_PROVIDER` unset or `none` schedules nothing.
    if (emailProviderSends(process.env)) {
      const workspace = await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", ctx.access.workspaceId))
        .first();
      await ctx.scheduler.runAfter(0, internal.emailActions.sendInvitationEmail, {
        recipientEmail: args.email.trim().toLowerCase(),
        workspaceName: workspace?.name ?? "a Rumik workspace",
        inviterName: ctx.access.member.displayName,
        role: args.role,
        token: created.token,
      });
    }
    return created;
  },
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
