import { v } from "convex/values";
import { agentMutation, agentQuery } from "./lib/agentGuard";
import { requireRouteScope } from "./lib/agentRoutes";
import { appError } from "./lib/errors";
import type { Access } from "./lib/guard";
import { statusCategoryValidator } from "./lib/validators";
import {
  getIssueForAgent,
  listTeamIssuesPage,
  startIssue,
  type IssueForAgent,
  type IssuePage,
  type StartedIssue,
} from "./model/agentIssues";
import { getIssueByKey } from "./model/issues";
import { releaseAgentLease, renewLease, type LeaseView } from "./model/leases";
import { requireLogicalId, type WriteCtx } from "./model/shared";

// The internal handlers behind `/agent/v1/*` (the route table is `lib/agentRoutes.ts`). Each one is
// built by `agentQuery` or `agentMutation`, which resolve the key hash into an `Access` and never
// read `ctx.auth`. Each runs the same `model/*` function a member's public function runs.

export type WhoAmI = {
  agent: { id: string; name: string };
  delegator: { id: string; displayName: string };
  workspace: { id: string; name: string; slug: string; issuePrefix: string };
  scopes: string[];
  personalScope: boolean;
  teams: { id: string; key: string; name: string }[];
  keyExpiresAt?: number;
};

/** Who the key is: the agent, its delegator, the workspace, the key's scopes and its teams. Never a key or hash. */
export const whoami = agentQuery({
  args: {},
  handler: async (ctx): Promise<WhoAmI> => {
    requireRouteScope(ctx.access, "agent.whoami");
    const { access } = ctx;
    const agentKey = access.agentKey!;
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", access.workspaceId))
      .first();
    if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
    const key = await ctx.sys.db
      .query("agentKeys")
      .withIndex("by_logical_id", (q) => q.eq("id", agentKey.id))
      .first();
    const teams: WhoAmI["teams"] = [];
    for (const teamId of access.teamIds) {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", teamId))
        .first();
      if (team !== null && team.archivedAt === undefined) {
        teams.push({ id: team.id, key: team.key, name: team.name });
      }
    }
    teams.sort((a, b) => a.key.localeCompare(b.key));
    return {
      agent: { id: access.actor.id, name: agentKey.agentName },
      delegator: { id: access.member.id, displayName: access.member.displayName },
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        issuePrefix: workspace.issuePrefix,
      },
      scopes: [...agentKey.scopes],
      personalScope: agentKey.personalScope,
      teams,
      ...(key?.expiresAt === undefined ? {} : { keyExpiresAt: key.expiresAt }),
    };
  },
});

/** A page of a team's live issues, by team key, in sort-key order. */
export const issuesList = agentQuery({
  args: {
    teamKey: v.string(),
    statusCategory: v.optional(statusCategoryValidator),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<IssuePage> => {
    requireRouteScope(ctx.access, "issues.list");
    return await listTeamIssuesPage(ctx, ctx.access, args);
  },
});

/** One issue by key with its lease holder, description (ProseMirror JSON) and branch name. */
export const issuesGet = agentQuery({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<IssueForAgent> => {
    requireRouteScope(ctx.access, "issues.get");
    return await getIssueForAgent(ctx, ctx.access, args);
  },
});

/** The issue behind a key such as `RMK-12`; unknown, or in a scope the key cannot read, is `NOT_FOUND`. */
async function issueIdOf(
  ctx: Parameters<typeof getIssueByKey>[0],
  access: Access,
  key: string,
): Promise<string> {
  const issue = await getIssueByKey(ctx, access, { key });
  if (issue === null) throw appError("NOT_FOUND", "Issue not found");
  return issue.id;
}

/** Claims the lease and starts the issue (assignee, status, branch name) in one mutation. */
export const issuesStart = agentMutation({
  args: {
    key: v.string(),
    operationId: v.string(),
    leaseTokenHash: v.string(),
    ttlMinutes: v.optional(v.number()),
    runUrl: v.optional(v.string()),
    typeOverride: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<StartedIssue> => {
    requireRouteScope(ctx.access, "issues.start");
    requireLogicalId(args.operationId, "operationId");
    return await startIssue(ctx as WriteCtx, ctx.access, args);
  },
});

const leaseArgs = {
  key: v.string(),
  operationId: v.string(),
  leaseTokenHash: v.string(),
};

export const leasesRenew = agentMutation({
  args: { ...leaseArgs, ttlMinutes: v.optional(v.number()), runUrl: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ lease: LeaseView }> => {
    requireRouteScope(ctx.access, "leases.renew");
    requireLogicalId(args.operationId, "operationId");
    const issueId = await issueIdOf(ctx, ctx.access, args.key);
    const { lease } = await renewLease(ctx as WriteCtx, ctx.access, {
      issueId,
      operationId: args.operationId,
      tokenHash: args.leaseTokenHash,
      ...(args.ttlMinutes === undefined ? {} : { ttlMinutes: args.ttlMinutes }),
      ...(args.runUrl === undefined ? {} : { runUrl: args.runUrl }),
    });
    return { lease };
  },
});

export const leasesRelease = agentMutation({
  args: leaseArgs,
  handler: async (ctx, args): Promise<{ lease: LeaseView }> => {
    requireRouteScope(ctx.access, "leases.release");
    requireLogicalId(args.operationId, "operationId");
    const issueId = await issueIdOf(ctx, ctx.access, args.key);
    const { lease } = await releaseAgentLease(ctx as WriteCtx, ctx.access, {
      issueId,
      operationId: args.operationId,
      tokenHash: args.leaseTokenHash,
    });
    return { lease };
  },
});
