// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import {
  EMAIL_TEMPLATE_VALUES,
  buildInviteUrl,
  createEmailService,
  describeEmailFailure,
  readEmailConfig,
  type EmailMessage,
} from "./lib/email";
import { appError } from "./lib/errors";
import { guardedMutation } from "./lib/guard";
import { rateLimit } from "./lib/rateLimits";
import { requireTestEmailRecipient } from "./model/emailTest";

/**
 * Sends one invitation email. Scheduled by `createInvitation` only when `EMAIL_PROVIDER` sends
 * real mail; the invite link the admin copies never depends on it. `token` is the single-use
 * invite token, so this function is internal and its arguments appear only in the scheduler (see
 * `createInvitation` for why that is acceptable). Before it sends, it re-checks `invitationId`: a
 * job that waited past a revoke, a re-invite of the same email, an acceptance or the expiry skips
 * the send quietly, so a dead link is never mailed.
 */
export const sendInvitationEmail = internalAction({
  args: {
    recipientEmail: v.string(),
    workspaceName: v.string(),
    inviterName: v.string(),
    role: v.string(),
    invitationId: v.string(),
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const config = readEmailConfig(process.env);
    const siteUrl = process.env.SITE_URL?.trim();
    if (!siteUrl) {
      throw new Error(
        "SITE_URL is not set on this Convex deployment; an invitation email needs it to build the link.",
      );
    }
    const convexSiteUrl = process.env.CONVEX_SITE_URL?.trim();
    if (!convexSiteUrl) {
      throw new Error(
        "CONVEX_SITE_URL is not set on this Convex deployment; an invitation email needs it to build the link.",
      );
    }
    const deliverable = await ctx.runQuery(internal.invitations.isInvitationDeliverable, {
      invitationId: args.invitationId,
    });
    if (!deliverable) return;
    try {
      const result = await createEmailService(config).sendEmail(
        EMAIL_TEMPLATE_VALUES.INVITATION,
        args.recipientEmail,
        {
          workspaceName: args.workspaceName,
          inviterName: args.inviterName,
          role: args.role,
          inviteUrl: buildInviteUrl({ convexSiteUrl, token: args.token }),
          siteUrl,
        },
      );
      if (result.id) {
        console.log(`[email] sent invitation email via ${config.provider} (id=${result.id})`);
      }
    } catch (err) {
      const { summary, fields } = describeEmailFailure(err);
      console.error(`[email] failed to send invitation email: ${summary}`, fields);
      throw err;
    }
  },
});

/** Sends one prebuilt message with the deployment's configured provider (the test email). */
export const sendMessage = internalAction({
  args: { to: v.string(), subject: v.string(), text: v.string() },
  handler: async (_ctx, args) => {
    const config = readEmailConfig(process.env);
    const message: EmailMessage = { to: args.to, subject: args.subject, text: args.text };
    try {
      const result = await createEmailService(config).sendRaw(
        message,
        EMAIL_TEMPLATE_VALUES.TEST_EMAIL,
      );
      if (result.id) {
        console.log(`[email] sent test email via ${config.provider} (id=${result.id})`);
      }
    } catch (err) {
      const { summary, fields } = describeEmailFailure(err);
      console.error(`[email] failed to send test email: ${summary}`, fields);
      throw err;
    }
  },
});

/**
 * Owner only: sends a test email to the owner's own address, to check the provider variables.
 * It is a guarded mutation that schedules the action, so the workspace guard and the owner check
 * run before anything leaves the deployment, and an agent can never call it.
 */
export const sendTestEmail = guardedMutation({
  args: {},
  handler: async (ctx) => {
    const to = requireTestEmailRecipient(ctx, ctx.access, {});
    const now = Date.now();
    // `rateLimits` is server only, so the bucket is written through `ctx.sys.db`.
    const limit = await rateLimit(ctx.sys, {
      name: "testEmailSends",
      key: ctx.access.workspaceId,
      throws: false,
    });
    if (!limit.ok) {
      throw appError("RATE_LIMITED", "Too many test emails in a short time; try again later", {
        retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
      });
    }
    await ctx.scheduler.runAfter(0, internal.emailActions.sendMessage, {
      to,
      subject: "Rumik test email",
      text: "This is a test email from your Rumik server. Email delivery is configured.",
    });
    return { to };
  },
});
