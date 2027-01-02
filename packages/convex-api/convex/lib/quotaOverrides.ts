import { v } from "convex/values";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { appError } from "./errors";
import { isWorkspaceActive } from "./workspaceState";

export const MAX_QUOTA_NOTE_LENGTH = 200;

export const quotaOverrideArgs = {
  workspaceId: v.optional(v.string()),
  workspaceSlug: v.optional(v.string()),
  maxMembers: v.optional(v.union(v.number(), v.null())),
  maxTeams: v.optional(v.union(v.number(), v.null())),
  maxIssues: v.optional(v.union(v.number(), v.null())),
  maxDocs: v.optional(v.union(v.number(), v.null())),
  allowAgentKeys: v.optional(v.union(v.boolean(), v.null())),
  note: v.optional(v.union(v.string(), v.null())),
};

export type QuotaOverrideArgs = {
  workspaceId?: string;
  workspaceSlug?: string;
  maxMembers?: number | null;
  maxTeams?: number | null;
  maxIssues?: number | null;
  maxDocs?: number | null;
  allowAgentKeys?: boolean | null;
  note?: string | null;
};

export async function resolveTargetWorkspaceId(
  db: GenericDatabaseReader<DataModel>,
  args: { workspaceId?: string; workspaceSlug?: string },
): Promise<string> {
  const id = args.workspaceId?.trim();
  const slug = args.workspaceSlug?.trim().toLowerCase();
  if (!id && !slug) {
    throw appError("VALIDATION", "Pass either workspaceId or workspaceSlug");
  }
  const byId = id
    ? await db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first()
    : null;
  const bySlug = slug
    ? await db
        .query("workspaces")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first()
    : null;
  if (id && slug && (byId === null || bySlug === null || byId.id !== bySlug.id)) {
    throw appError("VALIDATION", "workspaceId and workspaceSlug must refer to the same workspace");
  }
  const workspace = byId ?? bySlug;
  if (!isWorkspaceActive(workspace)) throw appError("NOT_FOUND", "Workspace not found");
  return workspace.id;
}

export function validateQuotaCap(
  value: number | null | undefined,
  field: string,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw appError("VALIDATION", `${field} must be a positive integer`, { field });
  }
  return value;
}

/**
 * Sets or updates the per-workspace trial quota overrides in `workspaceQuotas` (`serverOnly`).
 * Omitted fields stay as stored; `null` clears that field back to the deployment default, and
 * clearing every override field removes the row (unless a tier or plan lives on it). Shared by the
 * operator `workspaces:setWorkspaceQuota` function and the `/ops/v1/quotas.override` route.
 */
export async function applyQuotaOverride(ctx: Pick<MutationCtx, "db">, args: QuotaOverrideArgs) {
  const workspaceId = await resolveTargetWorkspaceId(ctx.db, args);
  const maxMembers = validateQuotaCap(args.maxMembers, "maxMembers");
  const maxTeams = validateQuotaCap(args.maxTeams, "maxTeams");
  const maxIssues = validateQuotaCap(args.maxIssues, "maxIssues");
  const maxDocs = validateQuotaCap(args.maxDocs, "maxDocs");
  let note: string | undefined;
  if (args.note !== undefined && args.note !== null) {
    const trimmed = args.note.trim();
    if (trimmed.length > MAX_QUOTA_NOTE_LENGTH) {
      throw appError("VALIDATION", `note must be at most ${MAX_QUOTA_NOTE_LENGTH} characters`, {
        field: "note",
      });
    }
    note = trimmed === "" ? undefined : trimmed;
  }

  const existing = await ctx.db
    .query("workspaceQuotas")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();

  const next = {
    maxMembers: args.maxMembers === undefined ? existing?.maxMembers : maxMembers,
    maxTeams: args.maxTeams === undefined ? existing?.maxTeams : maxTeams,
    maxIssues: args.maxIssues === undefined ? existing?.maxIssues : maxIssues,
    maxDocs: args.maxDocs === undefined ? existing?.maxDocs : maxDocs,
    allowAgentKeys:
      args.allowAgentKeys === undefined
        ? existing?.allowAgentKeys
        : args.allowAgentKeys === null
          ? undefined
          : args.allowAgentKeys,
    note: args.note === undefined ? existing?.note : note,
  };

  const hasOverride =
    next.maxMembers !== undefined ||
    next.maxTeams !== undefined ||
    next.maxIssues !== undefined ||
    next.maxDocs !== undefined ||
    next.allowAgentKeys !== undefined;

  const preserved =
    existing === null
      ? {}
      : {
          ...(existing.tier === undefined ? {} : { tier: existing.tier }),
          ...(existing.alertThresholds === undefined
            ? {}
            : { alertThresholds: existing.alertThresholds }),
          ...(existing.budgetUsedPct === undefined
            ? {}
            : { budgetUsedPct: existing.budgetUsedPct }),
          ...(existing.plan === undefined ? {} : { plan: existing.plan }),
        };
  const hasPreserved = Object.keys(preserved).length > 0;

  if (!hasOverride) {
    if (existing !== null) {
      if (hasPreserved) {
        await ctx.db.replace(existing._id, {
          workspaceId,
          ...preserved,
          updatedAt: Date.now(),
        });
      } else {
        await ctx.db.delete(existing._id);
      }
    }
    return null;
  }

  const updatedAt = Date.now();
  const record = {
    workspaceId,
    ...preserved,
    ...(next.maxMembers === undefined ? {} : { maxMembers: next.maxMembers }),
    ...(next.maxTeams === undefined ? {} : { maxTeams: next.maxTeams }),
    ...(next.maxIssues === undefined ? {} : { maxIssues: next.maxIssues }),
    ...(next.maxDocs === undefined ? {} : { maxDocs: next.maxDocs }),
    ...(next.allowAgentKeys === undefined ? {} : { allowAgentKeys: next.allowAgentKeys }),
    ...(next.note === undefined ? {} : { note: next.note }),
    updatedAt,
  };
  if (existing === null) {
    await ctx.db.insert("workspaceQuotas", record);
  } else {
    await ctx.db.replace(existing._id, record);
  }
  return record;
}
