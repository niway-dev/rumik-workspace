import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import {
  applyQuotaOverride,
  quotaOverrideArgs,
  resolveTargetWorkspaceId,
} from "./lib/quotaOverrides";
import { guardedMutation, guardedQuery, identityMutation, identityQuery } from "./lib/guard";
import { readTrialQuotaUsage, type TrialQuotaUsage } from "./lib/trialQuotas";
import * as model from "./model/workspaces";

export const createWorkspace = identityMutation({
  args: {
    name: v.string(),
    slug: v.string(),
    issuePrefix: v.string(),
    timezone: v.string(),
    displayName: v.string(),
    firstTeam: v.object({ name: v.string(), key: v.string() }),
  },
  handler: (ctx, args) => model.createWorkspace(ctx, ctx.identity, args),
});

export const listMyWorkspaces = identityQuery({
  args: {},
  handler: (ctx) => model.listMyWorkspaces(ctx, ctx.identity),
});

export const getWorkspace = guardedQuery({
  args: {},
  handler: (ctx) => model.getWorkspace(ctx, ctx.access),
});

export const updateWorkspace = guardedMutation({
  args: {
    name: v.optional(v.string()),
    timezone: v.optional(v.string()),
    branchNameTemplate: v.optional(v.union(v.string(), v.null())),
    description: v.optional(v.string()),
  },
  handler: (ctx, args) => model.updateWorkspace(ctx, ctx.access, args),
});

/**
 * The trial meter of Settings → Usage & Quotas: `{ enforced: false }` unless `TRIAL_SANDBOX_MODE`
 * is exactly `true`, otherwise the workspace's effective limits and how much of each is used
 * (caps, counts and a flag only). A read for any member of the workspace; it writes nothing, and it
 * is never gated by the caps it reports, so a workspace at 100% still sees its meter and exports.
 */
export const getTrialQuotaUsage = guardedQuery({
  args: {},
  handler: async (ctx): Promise<TrialQuotaUsage> =>
    readTrialQuotaUsage(
      ctx.db,
      ctx.sys.db,
      ctx.access.workspaceId,
      await ctx.sys.ownedWorkspaceCount(),
    ),
});

/**
 * Operator-only (`bunx convex run workspaces:setWorkspaceQuota ...`, never public). Sets or
 * updates per-workspace quota overrides in `workspaceQuotas` (`serverOnly`). Omitted fields stay
 * as stored; passing `null` clears that field back to the deployment default, and clearing every
 * override field removes the row.
 */
export const setWorkspaceQuota = internalMutation({
  args: quotaOverrideArgs,
  handler: (ctx, args) => applyQuotaOverride(ctx, args),
});

/**
 * Operator-only (`bunx convex run workspaces:clearWorkspaceQuota ...`, never public). Removes any
 * per-workspace trial quota overrides so the workspace returns to deployment defaults, while
 * preserving any usage degradation tier or storage plan on the same row. Idempotent.
 */
export const clearWorkspaceQuota = internalMutation({
  args: {
    workspaceId: v.optional(v.string()),
    workspaceSlug: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const workspaceId = await resolveTargetWorkspaceId(ctx.db, args);
    const rows = await ctx.db
      .query("workspaceQuotas")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    let cleared = false;
    for (const row of rows) {
      const hasTrial =
        row.maxMembers !== undefined ||
        row.maxTeams !== undefined ||
        row.maxIssues !== undefined ||
        row.maxDocs !== undefined ||
        row.allowAgentKeys !== undefined ||
        row.note !== undefined;
      const preserved = {
        ...(row.tier === undefined ? {} : { tier: row.tier }),
        ...(row.alertThresholds === undefined ? {} : { alertThresholds: row.alertThresholds }),
        ...(row.budgetUsedPct === undefined ? {} : { budgetUsedPct: row.budgetUsedPct }),
        ...(row.plan === undefined ? {} : { plan: row.plan }),
      };
      if (Object.keys(preserved).length > 0) {
        if (hasTrial) {
          await ctx.db.replace(row._id, {
            workspaceId,
            ...preserved,
            updatedAt: Date.now(),
          });
          cleared = true;
        }
      } else {
        await ctx.db.delete(row._id);
        cleared = true;
      }
    }
    return { workspaceId, cleared };
  },
});
