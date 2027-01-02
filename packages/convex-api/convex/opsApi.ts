import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { appError } from "./lib/errors";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import {
  applyQuotaOverride,
  quotaOverrideArgs,
  resolveTargetWorkspaceId,
} from "./lib/quotaOverrides";
import { applyWorkspacePlan } from "./workspaceQuotas";
import { effectiveWorkspaceTrialLimits, type TrialLimits } from "./lib/trialQuotas";

const planValidator = v.union(v.literal("free"), v.literal("pro"), v.literal("enterprise"));

export type QuotaOverrideView = {
  workspaceId: string;
  slug: string;
  overrides: {
    maxMembers: number | null;
    maxTeams: number | null;
    maxIssues: number | null;
    maxDocs: number | null;
    allowAgentKeys: boolean | null;
    note: string | null;
    plan: "free" | "pro" | "enterprise" | null;
  };
  /** The limits now in force, or `null` on a deployment that does not run the trial. */
  effectiveLimits: TrialLimits | null;
};

/**
 * Operator-only (`POST /ops/v1/quotas.override`, or `npx convex run opsApi:overrideQuota`). Sets the
 * per-workspace trial caps and, optionally, the storage plan in one transaction, then returns the
 * stored override and the limits now in force: caps, flags and a note, never a title, name or body.
 * It reuses the same helpers as `workspaces:setWorkspaceQuota` and `workspaceQuotas:setWorkspacePlan`,
 * so the route and the CLI cannot drift. Idempotent: the same call twice leaves the same row.
 */
export const overrideQuota = internalMutation({
  args: {
    ...quotaOverrideArgs,
    plan: v.optional(planValidator),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<QuotaOverrideView> => {
    const { plan, operatorEmail, ...override } = args;
    const workspaceId = await resolveTargetWorkspaceId(ctx.db, override);
    const touchesOverride =
      override.maxMembers !== undefined ||
      override.maxTeams !== undefined ||
      override.maxIssues !== undefined ||
      override.maxDocs !== undefined ||
      override.allowAgentKeys !== undefined ||
      override.note !== undefined;
    if (!touchesOverride && plan === undefined) {
      throw appError("VALIDATION", "Pass at least one override field or a plan");
    }
    const beforeRow = await ctx.db
      .query("workspaceQuotas")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (touchesOverride) await applyQuotaOverride(ctx, { ...override, workspaceId });
    if (typeof override.note === "string" && override.note.trim() !== "") {
      // A note is stored with a cap override only; refuse it alone instead of answering 200 with it
      // dropped (the throw rolls the whole mutation back, plan included).
      const stored = await ctx.db
        .query("workspaceQuotas")
        .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
        .first();
      if (stored?.note === undefined) {
        throw appError("VALIDATION", "A note is stored with a cap override: pass a cap with it", {
          field: "note",
        });
      }
    }
    if (plan !== undefined) await applyWorkspacePlan(ctx, workspaceId, plan);

    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
      .first();
    const row = await ctx.db
      .query("workspaceQuotas")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .first();
    const quotaState = (value: typeof row) => ({
      maxMembers: value?.maxMembers ?? null,
      maxTeams: value?.maxTeams ?? null,
      maxIssues: value?.maxIssues ?? null,
      maxDocs: value?.maxDocs ?? null,
      allowAgentKeys: value?.allowAgentKeys ?? null,
      note: value?.note ?? null,
      plan: value?.plan ?? null,
    });
    if (JSON.stringify(quotaState(beforeRow)) !== JSON.stringify(quotaState(row))) {
      await writeAuditEvent(ctx.db, {
        workspaceId,
        action: "operator.quota_overridden",
        actor: await operatorAuditActor(operatorEmail),
        target: { kind: "workspace", id: workspaceId },
        outcome: "success",
        metadata: { scopeKeys: ["ws"] },
      });
    }
    return {
      workspaceId,
      slug: workspace?.slug ?? "",
      overrides: {
        maxMembers: row?.maxMembers ?? null,
        maxTeams: row?.maxTeams ?? null,
        maxIssues: row?.maxIssues ?? null,
        maxDocs: row?.maxDocs ?? null,
        allowAgentKeys: row?.allowAgentKeys ?? null,
        note: row?.note ?? null,
        plan: row?.plan ?? null,
      },
      effectiveLimits: await effectiveWorkspaceTrialLimits(ctx.db, workspaceId),
    };
  },
});
