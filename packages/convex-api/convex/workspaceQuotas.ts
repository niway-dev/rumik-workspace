import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { appError } from "./lib/errors";
import { guardedQuery } from "./lib/guard";
import {
  QUOTA_ALERT_THRESHOLDS,
  alertLevelFor,
  usageDegradationEnforced,
  type QuotaTier,
} from "./lib/usagePolicy";

const tierValidator = v.union(v.literal("normal"), v.literal("soft_cap"), v.literal("hard_cap"));

/**
 * Sets the degradation tier of one workspace; the only writer of `workspaceQuotas`. Internal: an
 * operator runs it (`npx convex run workspaceQuotas:setWorkspaceQuota`) or a sync from the metering
 * API calls it. Nothing on a read path writes this table. Always callable, so raising a cap is never
 * gated by the cap.
 */
export const setWorkspaceQuota = internalMutation({
  args: {
    workspaceId: v.string(),
    tier: tierValidator,
    budgetUsedPct: v.optional(v.number()),
    alertThresholds: v.optional(v.array(v.number())),
  },
  handler: async (ctx, args): Promise<null> => {
    const pct = args.budgetUsedPct;
    if (pct !== undefined && (!Number.isFinite(pct) || pct < 0)) {
      throw appError("VALIDATION", "budgetUsedPct must be a finite number of at least 0");
    }
    if (args.alertThresholds?.some((limit) => !QUOTA_ALERT_THRESHOLDS.includes(limit))) {
      throw appError("VALIDATION", "alertThresholds may only hold 75, 90 and 100");
    }
    const existing = await ctx.db
      .query("workspaceQuotas")
      .withIndex("by_ws", (q) => q.eq("workspaceId", args.workspaceId))
      .first();
    const fields = {
      tier: args.tier,
      alertThresholds: args.alertThresholds ??
        existing?.alertThresholds ?? [...QUOTA_ALERT_THRESHOLDS],
      updatedAt: Date.now(),
      ...(pct === undefined ? {} : { budgetUsedPct: pct }),
    };
    // The setter states the whole row: an omitted `budgetUsedPct` clears the old one, so recovering
    // to `normal` without a figure cannot leave a stale 140% behind.
    if (existing === null) {
      await ctx.db.insert("workspaceQuotas", { workspaceId: args.workspaceId, ...fields });
    } else {
      await ctx.db.replace(existing._id, { workspaceId: args.workspaceId, ...fields });
    }
    return null;
  },
});

/**
 * What the Usage & Quotas screen reads: the tier and the alert level of the member's workspace.
 * A read: it writes nothing. `normal` and `enforced: false` on a deployment that does not enforce
 * degradation, whatever the table holds.
 */
export const getWorkspaceQuota = guardedQuery({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    enforced: boolean;
    tier: QuotaTier;
    budgetUsedPct: number | null;
    alertThresholds: number[];
    alertLevel: 0 | 75 | 90 | 100;
  }> => {
    const empty = {
      enforced: false,
      tier: "normal" as const,
      budgetUsedPct: null,
      alertThresholds: [...QUOTA_ALERT_THRESHOLDS],
      alertLevel: 0 as const,
    };
    if (!usageDegradationEnforced()) return empty;
    const row = await ctx.sys.db
      .query("workspaceQuotas")
      .withIndex("by_ws", (q) => q.eq("workspaceId", ctx.access.workspaceId))
      .first();
    if (row === null) return { ...empty, enforced: true };
    return {
      enforced: true,
      tier: row.tier,
      budgetUsedPct: row.budgetUsedPct ?? null,
      alertThresholds: row.alertThresholds,
      // A capped tier is a 100% state whatever the stored percentage says, so the screen always
      // explains why agents are slowed or paused.
      alertLevel:
        row.tier === "normal" ? alertLevelFor(row.budgetUsedPct, row.alertThresholds) : 100,
    };
  },
});
