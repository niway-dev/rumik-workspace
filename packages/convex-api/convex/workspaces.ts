import { v } from "convex/values";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { appError } from "./lib/errors";
import { guardedMutation, guardedQuery, identityMutation, identityQuery } from "./lib/guard";
import * as model from "./model/workspaces";

const MAX_QUOTA_NOTE_LENGTH = 200;

async function resolveTargetWorkspaceId(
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
  if (id && slug) {
    if (byId === null || bySlug === null || byId.id !== bySlug.id) {
      throw appError(
        "VALIDATION",
        "workspaceId and workspaceSlug must refer to the same workspace",
      );
    }
    return byId.id;
  }
  const workspace = byId ?? bySlug;
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
  return workspace.id;
}

function validateQuotaCap(value: number | null | undefined, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw appError("VALIDATION", `${field} must be a positive integer`, { field });
  }
  return value;
}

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
 * Operator-only (`bunx convex run workspaces:setWorkspaceQuota ...`, never public). Sets or
 * updates per-workspace quota overrides in `workspaceQuotas` (`serverOnly`). Omitted fields stay
 * as stored; passing `null` clears that field back to the deployment default, and clearing every
 * override field removes the row.
 */
export const setWorkspaceQuota = internalMutation({
  args: {
    workspaceId: v.optional(v.string()),
    workspaceSlug: v.optional(v.string()),
    maxMembers: v.optional(v.union(v.number(), v.null())),
    maxIssues: v.optional(v.union(v.number(), v.null())),
    maxDocs: v.optional(v.union(v.number(), v.null())),
    allowAgentKeys: v.optional(v.union(v.boolean(), v.null())),
    note: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const workspaceId = await resolveTargetWorkspaceId(ctx.db, args);
    const maxMembers = validateQuotaCap(args.maxMembers, "maxMembers");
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
  },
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
