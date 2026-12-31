import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { appError } from "./lib/errors";
import { projectStateValidator, statusCategoryValidator } from "./lib/validators";
import {
  activeMemberByEmail,
  errorText,
  importItem,
  type ImportItem,
  type ItemResult,
} from "./model/linearImport";
import { isWorkspaceActive, requireActiveWorkspace } from "./lib/workspaceState";

/**
 * The server half of the one-shot Linear importer (`packages/linear-importer`). Internal only: it
 * is run by an operator through `convex run --deployment dev`, never by a client, and it acts as
 * a named member so every write passes the same scope checks and reaches the sync feed.
 */

const itemValidator = v.union(
  v.object({
    kind: v.literal("status"),
    linearId: v.string(),
    teamId: v.string(),
    name: v.string(),
    category: statusCategoryValidator,
  }),
  v.object({
    kind: v.literal("label"),
    linearId: v.string(),
    scopeKey: v.string(),
    name: v.string(),
    color: v.string(),
  }),
  v.object({
    kind: v.literal("project"),
    linearId: v.string(),
    scopeKey: v.string(),
    name: v.string(),
    state: v.optional(projectStateValidator),
    leadEmail: v.optional(v.string()),
    startDate: v.optional(v.string()),
    targetDate: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal("issue"),
    linearId: v.string(),
    teamId: v.string(),
    title: v.string(),
    statusLinearId: v.optional(v.string()),
    priority: v.number(),
    labelLinearIds: v.array(v.string()),
    assigneeEmail: v.optional(v.string()),
    projectLinearId: v.optional(v.string()),
    parentLinearId: v.optional(v.string()),
    estimate: v.optional(v.number()),
    startDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    // A JSON string, not a nested value: Convex limits value nesting to 16 levels and a ProseMirror
    // document inside `items` would pass it (the same reason `bodies.contentJson` is text).
    contentJson: v.string(),
  }),
  v.object({
    kind: v.literal("comment"),
    linearId: v.string(),
    issueLinearId: v.string(),
    parentLinearId: v.optional(v.string()),
    body: v.string(),
    authorName: v.optional(v.string()),
    authorEmail: v.optional(v.string()),
    createdAt: v.string(),
  }),
);

/**
 * What the importer needs to plan a run: the workspace, the member it acts as, and the teams,
 * members, statuses, labels and projects that already exist. Reads only.
 */
export const describeTarget = internalQuery({
  args: { workspaceSlug: v.string(), actingEmail: v.optional(v.string()) },
  handler: async (ctx, { workspaceSlug, actingEmail }) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_slug", (q) => q.eq("slug", workspaceSlug))
      .first();
    if (!isWorkspaceActive(workspace))
      throw appError("NOT_FOUND", `No workspace with slug "${workspaceSlug}"`);
    const workspaceId = workspace.id;

    const members = (
      await ctx.db
        .query("members")
        .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
        .collect()
    ).map((m) => ({ id: m.id, email: m.email, displayName: m.displayName, role: m.role }));

    const acting =
      actingEmail === undefined
        ? members.filter((m) => m.role === "owner")
        : [await activeMemberByEmail(ctx, workspaceId, actingEmail)].flatMap((m) =>
            m === null
              ? []
              : [{ id: m.id, email: m.email, displayName: m.displayName, role: m.role }],
          );
    if (acting.length !== 1) {
      throw appError(
        "VALIDATION",
        actingEmail === undefined
          ? "The workspace has more than one owner (or none): pass the acting member's email"
          : `No active member with email ${actingEmail}`,
      );
    }
    const actingMember = acting[0]!;
    if (actingMember.role === "member") {
      throw appError("FORBIDDEN", "The importing member must be an owner or admin");
    }

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_ws_member", (q) =>
        q.eq("workspaceId", workspaceId).eq("memberId", actingMember.id),
      )
      .collect();
    const teams = await ctx.db
      .query("teams")
      .withIndex("by_ws_key", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    const statuses = await ctx.db
      .query("statuses")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    const labels = await ctx.db
      .query("labels")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    const projects = await ctx.db
      .query("projects")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    const live = <T extends { archivedAt?: number }>(rows: T[]) =>
      rows.filter((row) => row.archivedAt === undefined);
    return {
      workspaceId,
      issuePrefix: workspace.issuePrefix,
      actingMemberId: actingMember.id,
      // An owner or admin reads every team but writes only in the teams they belong to.
      actingTeamIds: memberships.filter((m) => m.archivedAt === undefined).map((m) => m.teamId),
      members,
      teams: live(teams).map((t) => ({ id: t.id, key: t.key, name: t.name })),
      statuses: live(statuses).map((s) => ({
        id: s.id,
        teamId: s.teamId,
        name: s.name,
        category: s.category,
      })),
      labels: live(labels).map((l) => ({ id: l.id, scopeKey: l.scopeKey, name: l.name })),
      projects: live(projects).map((p) => ({ id: p.id, scopeKey: p.scopeKey, name: p.name })),
    };
  },
});

/** Which of these Linear ids already have a Rumik row (so a re-run can skip them). */
export const mappedIds = internalQuery({
  args: { workspaceId: v.string(), kind: v.string(), linearIds: v.array(v.string()) },
  handler: async (ctx, { workspaceId, kind, linearIds }) => {
    await requireActiveWorkspace(ctx.db, workspaceId);
    const mapped: string[] = [];
    for (const linearId of linearIds) {
      const row = await ctx.db
        .query("linearImportMap")
        .withIndex("by_ws_kind_linear", (q) =>
          q.eq("workspaceId", workspaceId).eq("kind", kind).eq("linearId", linearId),
        )
        .first();
      if (row !== null) mapped.push(linearId);
    }
    return mapped;
  },
});

/** One item in its own transaction: a failure rolls back that item only (see `importBatch`). */
export const importOne = internalMutation({
  args: { workspaceId: v.string(), actingMemberId: v.string(), item: itemValidator },
  handler: async (ctx, { workspaceId, actingMemberId, item }): Promise<ItemResult> => {
    await requireActiveWorkspace(ctx.db, workspaceId);
    return await importItem(ctx, workspaceId, actingMemberId, item as ImportItem);
  },
});

/**
 * Imports the items in order. Each one runs as its own nested mutation, so an item that fails
 * validation is reported and rolled back without touching the others. Send dependencies first
 * (statuses, labels, projects, then issues, then comments).
 */
export const importBatch = internalMutation({
  args: {
    workspaceId: v.string(),
    actingMemberId: v.string(),
    items: v.array(itemValidator),
  },
  handler: async (ctx, { workspaceId, actingMemberId, items }): Promise<ItemResult[]> => {
    await requireActiveWorkspace(ctx.db, workspaceId);
    const results: ItemResult[] = [];
    for (const item of items) {
      try {
        results.push(
          await ctx.runMutation(internal.linearImport.importOne, {
            workspaceId,
            actingMemberId,
            item,
          }),
        );
      } catch (error) {
        results.push({
          kind: item.kind,
          linearId: item.linearId,
          outcome: "failed",
          error: errorText(error),
        });
      }
    }
    return results;
  },
});
