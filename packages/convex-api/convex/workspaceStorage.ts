import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { STORAGE_PLANS, planLimitBytes, planOf, type StoragePlan } from "./lib/storagePlans";
import { requireActiveWorkspace } from "./lib/workspaceState";

/** What the operator reads for one workspace: its plan and cap, the counter, and the real rows. */
export type WorkspaceStorageUsage = {
  workspaceId: string;
  plan: StoragePlan;
  /** The plan's cap in bytes; `null` is unlimited. */
  limitBytes: number | null;
  /** The reserved byte counter and file count: what the quota check reads. */
  reservedBytes: number;
  files: number;
};

const sum = (rows: Doc<"attachments">[]) => rows.reduce((total, row) => total + row.size, 0);

async function usageOf(
  ctx: {
    db: import("convex/server").GenericDatabaseReader<import("./_generated/dataModel").DataModel>;
  },
  workspaceId: string,
): Promise<WorkspaceStorageUsage> {
  const plan = await planOf(ctx.db, workspaceId);
  const counter = await ctx.db
    .query("workspaceStorage")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  return {
    workspaceId,
    plan,
    limitBytes: planLimitBytes(plan),
    reservedBytes: counter?.bytes ?? 0,
    files: counter?.files ?? 0,
  };
}

/**
 * The operator's view of files and bytes per workspace (decision 10):
 * `npx convex run workspaceStorage:usage` lists every workspace with a counter row (one that has reserved bytes), largest
 * first; `'{"workspaceId":"..."}'` names one (also a workspace that has none). Internal and read
 * only. Whether the cap is enforced is the deployment's `STORAGE_QUOTA_ENFORCED`; the figures are
 * kept either way.
 */
export const usage = internalQuery({
  args: { workspaceId: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ plans: Record<string, number | null>; workspaces: WorkspaceStorageUsage[] }> => {
    const plans = Object.fromEntries(
      Object.entries(STORAGE_PLANS).map(([name, plan]) => [name, plan.bytes]),
    );
    if (args.workspaceId !== undefined) {
      return { plans, workspaces: [await usageOf(ctx, args.workspaceId)] };
    }
    const counters = await ctx.db.query("workspaceStorage").collect();
    const workspaces = await Promise.all(counters.map((row) => usageOf(ctx, row.workspaceId)));
    return { plans, workspaces: workspaces.sort((a, b) => b.reservedBytes - a.reservedBytes) };
  },
});

/**
 * Recomputes one workspace's counter from its `attachments` rows: `npx convex run
 * workspaceStorage:recount '{"workspaceId":"..."}'`. Run it once per workspace before turning
 * `STORAGE_QUOTA_ENFORCED` on (rows written before the counter existed are not in it), and after
 * any manual repair of the table. Returns the counter before and after.
 */
export const recount = internalMutation({
  args: { workspaceId: v.string() },
  handler: async (
    ctx,
    { workspaceId },
  ): Promise<{
    before: { bytes: number; files: number };
    after: { bytes: number; files: number };
  }> => {
    await requireActiveWorkspace(ctx.db, workspaceId);
    const rows = await ctx.db
      .query("attachments")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    const after = { bytes: sum(rows), files: rows.length };
    const counter = await ctx.db
      .query("workspaceStorage")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .first();
    const before = { bytes: counter?.bytes ?? 0, files: counter?.files ?? 0 };
    if (counter === null) {
      await ctx.db.insert("workspaceStorage", { workspaceId, ...after, updatedAt: Date.now() });
    } else {
      await ctx.db.patch(counter._id, { ...after, updatedAt: Date.now() });
    }
    return { before, after };
  },
});
