import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { guardedQuery } from "./lib/guard";
import { writeAuditEvent } from "./lib/auditLog";
import { rateLimit } from "./lib/rateLimits";
import { auditActorValidator, auditOutcomeValidator, auditTargetValidator } from "./lib/validators";
import * as model from "./model/auditLog";

const accountActionValidator = v.union(
  v.literal("account.signed_in"),
  v.literal("account.sign_in_failed"),
  v.literal("account.password_reset_requested"),
  v.literal("account.password_reset_completed"),
  v.literal("account.email_verified"),
  v.literal("account.two_factor_enabled"),
  v.literal("account.two_factor_disabled"),
  v.literal("account.two_factor_failed"),
  v.literal("account.recovery_codes_regenerated"),
  v.literal("account.recovery_code_used"),
);

export const listAuditEvents = guardedQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: (ctx, args) => model.listAuditEvents(ctx, ctx.access, args),
});

export const recordAccountEvent = internalMutation({
  args: {
    action: accountActionValidator,
    actor: auditActorValidator,
    target: auditTargetValidator,
    outcome: auditOutcomeValidator,
    rateLimitKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { rateLimitKey, ...event } = args;
    if (rateLimitKey !== undefined) {
      const verdict = await rateLimit(ctx, {
        name: "authCallbackFailures",
        key: rateLimitKey,
        throws: false,
      });
      if (!verdict.ok) return;
    }
    await writeAuditEvent(ctx.db, event);
  },
});

export const listAuditEventsForOperator = internalQuery({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    workspaceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const query =
      args.workspaceId === undefined
        ? ctx.db.query("auditEvents").withIndex("by_at")
        : ctx.db
            .query("auditEvents")
            .withIndex("by_ws_at", (q) => q.eq("workspaceId", args.workspaceId!));
    const result = await query.order("desc").paginate({
      numItems: 50,
      cursor: args.cursor ?? null,
    });
    return {
      page: result.page.map(({ _id: _systemId, _creationTime: _createdAt, ...event }) => event),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});
