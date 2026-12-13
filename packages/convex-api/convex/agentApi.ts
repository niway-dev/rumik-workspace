import { v } from "convex/values";
import { agentMutation, agentQuery } from "./lib/agentGuard";
import { requireRouteScope } from "./lib/agentRoutes";
import { appError } from "./lib/errors";
import type { Access } from "./lib/guard";
import { statusCategoryValidator } from "./lib/validators";
import {
  appendAgentDraftOp,
  createIssueForAgent,
  getIssueForAgent,
  listTeamIssuesPage,
  publishAgentDraft,
  startIssue,
  type AgentCreateResult,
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

/** A live issue with the `publish` scope, else a draft in the delegator's `user:` scope. */
export const issuesCreate = agentMutation({
  args: {
    operationId: v.string(),
    issueId: v.string(),
    teamKey: v.string(),
    title: v.string(),
    statusId: v.optional(v.string()),
    priority: v.optional(v.number()),
    labelIds: v.optional(v.array(v.string())),
    assigneeMemberId: v.optional(v.string()),
    projectId: v.optional(v.string()),
    parentIssueId: v.optional(v.string()),
    estimate: v.optional(v.number()),
    startDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    sortKey: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<AgentCreateResult> => {
    requireRouteScope(ctx.access, "issues.create");
    requireLogicalId(args.operationId, "operationId");
    return await createIssueForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

// `opType`, `targetKind` stay plain strings so a bad value is the app's `VALIDATION`.
const draftOp = v.object({
  opType: v.string(),
  targetKind: v.string(),
  targetId: v.string(),
  targetScopeKey: v.string(),
  baseRev: v.optional(v.number()),
  unknownBase: v.optional(v.boolean()),
  patch: v.any(),
});

/** Appends one `create` or `update` op to an agent-made changeset, creating it on first use. */
export const draftsCreate = agentMutation({
  args: {
    operationId: v.string(),
    changesetId: v.string(),
    name: v.optional(v.string()),
    op: draftOp,
  },
  handler: async (ctx, args): Promise<{ changesetId: string; opCount: number }> => {
    requireRouteScope(ctx.access, "drafts.create");
    requireLogicalId(args.operationId, "operationId");
    return await appendAgentDraftOp(ctx as WriteCtx, ctx.access, args);
  },
});

/** Publishes a changeset this agent created. */
export const draftsPublish = agentMutation({
  args: { operationId: v.string(), changesetId: v.string() },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "drafts.publish");
    requireLogicalId(args.operationId, "operationId");
    return await publishAgentDraft(ctx as WriteCtx, ctx.access, args);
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
