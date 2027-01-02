// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, query } from "./_generated/server";
import { emailProviderSends } from "./lib/email";
import { guardedMutation, guardedQuery, identityMutation } from "./lib/guard";
import * as model from "./model/invitations";
import { findActiveWorkspace } from "./lib/workspaceState";

export const createInvitation = guardedMutation({
  args: {
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member")),
    teamIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const mailsInvitee = emailProviderSends(process.env);
    const created = await model.createInvitation(ctx, ctx.access, { ...args, mailsInvitee });
    // Email is best effort and never part of the result: the copyable link stays the contract. A
    // deployment with `EMAIL_PROVIDER` unset or `none` schedules nothing. See docs/features/auth.md.
    //
    // Security note: `token` is the plaintext invite token, and Convex keeps a scheduled job's
    // arguments in `_scheduled_functions` until it has run and is cleaned up. That exposure is
    // accepted and bounded: the deployment owner can already read the table, the token is
    // single-use (acceptance checks the stored hash and the invited email), it expires in 7 days,
    // a re-invite or a revoke kills it at once, `sendInvitationEmail` re-checks the row before it
    // mails anything, and nothing is scheduled unless `EMAIL_PROVIDER` is `cloudflare` or
    // `resend`. See "Invitation tokens in scheduled jobs" in docs/features/auth.md.
    const recipientEmail = args.email.trim().toLowerCase();
    if (mailsInvitee && (await model.takeRecipientMail(ctx, ctx.access, recipientEmail))) {
      const workspace = await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", ctx.access.workspaceId))
        .first();
      await ctx.scheduler.runAfter(0, internal.emailActions.sendInvitationEmail, {
        recipientEmail,
        workspaceName: workspace?.name ?? "a Rumik workspace",
        inviterName: ctx.access.member.displayName,
        role: args.role,
        invitationId: created.invitationId,
        token: created.token,
      });
    }
    return created;
  },
});

/**
 * Internal: can this invitation still be accepted? True only while the row exists, is neither
 * accepted nor revoked (a re-invite of the same email revokes the older row) and has not expired.
 * `emailActions.sendInvitationEmail` calls it right before sending, so a job that waited past a
 * revoke, a supersede or the expiry mails nothing. Raw `ctx.db`: `invitations` is server only.
 */
export const isInvitationDeliverable = internalQuery({
  args: { invitationId: v.string() },
  handler: async (ctx, { invitationId }): Promise<boolean> => {
    const row = await ctx.db
      .query("invitations")
      .withIndex("by_logical_id", (q) => q.eq("id", invitationId))
      .first();
    return (
      row !== null &&
      row.acceptedAt === undefined &&
      row.revokedAt === undefined &&
      row.expiresAt > Date.now() &&
      (await findActiveWorkspace(ctx.db, row.workspaceId)) !== null
    );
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
