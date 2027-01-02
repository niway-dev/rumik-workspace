import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { appError } from "./lib/errors";
import { configuredStore, type StoreName } from "./lib/fileStorage";
import { guardedQuery } from "./lib/guard";
import { storageUsageOf } from "./lib/storagePlans";
import {
  QUOTA_ALERT_THRESHOLDS,
  alertLevelFor,
  usageDegradationEnforced,
  type QuotaTier,
} from "./lib/usagePolicy";
import { requireAdmin, requireMemberActor } from "./model/access";
import { requireActiveWorkspace } from "./lib/workspaceState";

const tierValidator = v.union(v.literal("normal"), v.literal("soft_cap"), v.literal("hard_cap"));
const planValidator = v.union(v.literal("free"), v.literal("pro"), v.literal("enterprise"));

/**
 * Sets the degradation tier of one workspace; the only writer of the tier fields of `workspaceQuotas`
 * (the cap overrides are `setWorkspaceQuota` in `workspaces.ts` and the ops `overrideQuota`). Internal: an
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
    await requireActiveWorkspace(ctx.db, args.workspaceId);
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
      // The tier setter never changes the storage plan or trial overrides: `replace` would drop them otherwise.
      ...(existing?.plan === undefined ? {} : { plan: existing.plan }),
      ...(existing?.maxMembers === undefined ? {} : { maxMembers: existing.maxMembers }),
      ...(existing?.maxTeams === undefined ? {} : { maxTeams: existing.maxTeams }),
      ...(existing?.maxIssues === undefined ? {} : { maxIssues: existing.maxIssues }),
      ...(existing?.maxDocs === undefined ? {} : { maxDocs: existing.maxDocs }),
      ...(existing?.allowAgentKeys === undefined
        ? {}
        : { allowAgentKeys: existing.allowAgentKeys }),
      ...(existing?.note === undefined ? {} : { note: existing.note }),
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
 * Sets the storage plan of one workspace and leaves its tier and trial overrides alone. Shared by
 * `setWorkspacePlan` and the `/ops/v1/quotas.override` route.
 */
export async function applyWorkspacePlan(
  ctx: Pick<MutationCtx, "db">,
  workspaceId: string,
  plan: "free" | "pro" | "enterprise",
): Promise<void> {
  const existing = await ctx.db
    .query("workspaceQuotas")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  if (existing === null) {
    await ctx.db.insert("workspaceQuotas", {
      workspaceId,
      tier: "normal",
      alertThresholds: [...QUOTA_ALERT_THRESHOLDS],
      plan,
      updatedAt: Date.now(),
    });
  } else {
    await ctx.db.patch(existing._id, { plan, updatedAt: Date.now() });
  }
}

/**
 * Sets the storage plan of one workspace (`free`, `pro` or `enterprise`; decision 10) and leaves its
 * degradation tier alone. Internal: an operator runs it
 * (`npx convex run workspaceQuotas:setWorkspacePlan '{"workspaceId":"...","plan":"pro"}'`). It only
 * matters on a deployment with `STORAGE_QUOTA_ENFORCED="true"`; a workspace with no row is `free`.
 */
export const setWorkspacePlan = internalMutation({
  args: { workspaceId: v.string(), plan: planValidator },
  handler: async (ctx, args): Promise<null> => {
    await requireActiveWorkspace(ctx.db, args.workspaceId);
    await applyWorkspacePlan(ctx, args.workspaceId, args.plan);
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
    const tier = row.tier ?? "normal";
    const alertThresholds = row.alertThresholds ?? [...QUOTA_ALERT_THRESHOLDS];
    return {
      enforced: true,
      tier,
      budgetUsedPct: row.budgetUsedPct ?? null,
      alertThresholds,
      // A capped tier is a 100% state whatever the stored percentage says, so the screen always
      // explains why agents are slowed or paused.
      alertLevel: tier === "normal" ? alertLevelFor(row.budgetUsedPct, alertThresholds) : 100,
    };
  },
});

export const getWorkspaceStorageUsage = guardedQuery({
  args: {},
  handler: async (ctx): Promise<{ bytes: number; files: number; store: StoreName | null }> => {
    requireMemberActor(ctx.access);
    requireAdmin(ctx.access);
    const usage = await storageUsageOf(ctx.sys.db, ctx.access.workspaceId);
    let store: StoreName | null = null;
    try {
      store = configuredStore();
    } catch {
      store = null;
    }
    return { ...usage, store };
  },
});
