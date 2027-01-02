import { v } from "convex/values";
import { flushOtSession, mergeIntoOtSession, wakeParkedOtSession } from "./docsCollab";
import { agentMutation, agentQuery } from "./lib/agentGuard";
import { describeAgentRoutes, requireRouteScope, type AgentCatalogRoute } from "./lib/agentRoutes";
import { appError } from "./lib/errors";
import type { Access } from "./lib/guard";
import { docStatusValidator, statusCategoryValidator } from "./lib/validators";
import {
  createDocForAgent,
  getDocForAgent,
  listDocsForAgent,
  requireDocByKey,
  resolveDocScope,
  updateDocForAgent,
  type AgentDocCreateResult,
  type AgentDocDetail,
  type AgentDocPage,
  type AgentDocUpdateResult,
} from "./model/agentDocs";
import { getAttachmentForAgent, type AgentAttachment } from "./model/agentAttachments";
import { publishAgentDoc } from "./model/docs";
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
import {
  createCommentForAgent,
  createLabelForAgent,
  createTeamForAgent,
  createProjectForAgent,
  listActivityForAgent,
  listCommentsForAgent,
  listLabelsForAgent,
  listProjectsForAgent,
  listContextForAgent,
  listStatusesForAgent,
  updateIssueForAgent,
  type AgentActivityEntry,
  type AgentContext,
} from "./model/agentTracker";
import { requireKeyScope } from "./model/access";
import {
  assignImportedPerson,
  forgetImportedPeople,
  listImportedPeople,
  recordImport,
} from "./model/agentImport";
import { getIssueByKey } from "./model/issues";
import { releaseAgentLease, renewLease, type LeaseView } from "./model/leases";
import { requireLogicalId, type WriteCtx } from "./model/shared";
import { applyWorkflow, getWorkflow, type WorkflowShowResult } from "./model/workflow";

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
  /** Only with `includeContext`: each team's statuses, labels and projects, and the workspace's labels and projects once. */
  context?: AgentContext;
};

/**
 * Who the key is: the agent, its delegator, the workspace, the key's scopes and its teams. Never a
 * key or hash. With `includeContext` it also returns what the key's teams hold (the `read` scope
 * is checked first, as `statuses.list`, `labels.list` and `projects.list` would).
 */
export const whoami = agentQuery({
  args: { includeContext: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<WhoAmI> => {
    requireRouteScope(ctx.access, "agent.whoami");
    if (args.includeContext === true) requireKeyScope(ctx.access, "read");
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
    const context =
      args.includeContext === true ? await listContextForAgent(ctx, access, teams) : undefined;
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
      ...(context === undefined ? {} : { context }),
    };
  },
});

/** Every route as data (summary, arguments, body cap) and whether this key's scopes can call it. */
export const catalog = agentQuery({
  args: {},
  handler: async (ctx): Promise<{ routes: AgentCatalogRoute[] }> => {
    requireRouteScope(ctx.access, "agent.catalog");
    return { routes: describeAgentRoutes(ctx.access.agentKey!.scopes) };
  },
});

/** A page of a team's live issues, by team key, in sort-key order. */
export const issuesList = agentQuery({
  args: {
    teamKey: v.string(),
    statusId: v.optional(v.string()),
    statusCategory: v.optional(statusCategoryValidator),
    text: v.optional(v.string()),
    // Layer 5's v1 filter schema lands with 5a.1; until then the argument is refused by name.
    filters: v.optional(v.any()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<IssuePage> => {
    requireRouteScope(ctx.access, "issues.list");
    const { filters, ...rest } = args;
    if (filters !== undefined) {
      throw appError("VALIDATION", "filters are not available yet; use text and statusCategory", {
        field: "filters",
      });
    }
    return await listTeamIssuesPage(ctx, ctx.access, rest);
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

/** The history of an issue, newest revision first; `sinceRev` keeps only later operations. */
export const issuesActivity = agentQuery({
  args: { key: v.string(), sinceRev: v.optional(v.number()), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ activity: AgentActivityEntry[]; truncated: boolean }> => {
    requireRouteScope(ctx.access, "issues.activity");
    return await listActivityForAgent(ctx, ctx.access, args);
  },
});

/** One attachment (metadata and a signed URL) the key can read through its root. */
export const attachmentsGet = agentQuery({
  args: { attachmentId: v.string() },
  handler: async (ctx, args): Promise<{ attachment: AgentAttachment }> => {
    requireRouteScope(ctx.access, "attachments.get");
    return await getAttachmentForAgent(ctx, ctx.access, args);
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
    ifStatusId: v.optional(v.string()),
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
    specDocId: v.optional(v.string()),
    specDocKey: v.optional(v.string()),
    docIds: v.optional(v.array(v.string())),
    docKeys: v.optional(v.array(v.string())),
    descriptionJson: v.optional(v.string()),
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
    return await publishAgentDraft(ctx as WriteCtx, ctx.access, args, {
      mergeIntoOtSession: (doc, input) => mergeIntoOtSession(ctx, doc, input),
      afterArchiveDoc: (doc) => wakeParkedOtSession(ctx, doc),
    });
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

/** The comments of an issue the key can read, oldest first. */
export const commentsList = agentQuery({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "comments.list");
    return await listCommentsForAgent(ctx, ctx.access, args);
  },
});

/** A plain-text comment authored by the agent on behalf of its delegator. */
export const commentsCreate = agentMutation({
  args: {
    key: v.string(),
    operationId: v.string(),
    body: v.string(),
    parentCommentId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ commentId: string }> => {
    requireRouteScope(ctx.access, "comments.create");
    requireLogicalId(args.operationId, "operationId");
    return await createCommentForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

const nullableString = v.union(v.string(), v.null());

/** The fields `issues.update` may change; `null` clears an optional one. Anything else is refused. */
const issuePatch = v.object({
  title: v.optional(v.string()),
  statusId: v.optional(v.string()),
  priority: v.optional(v.number()),
  labelIds: v.optional(v.array(v.string())),
  projectId: v.optional(nullableString),
  sprintId: v.optional(nullableString),
  assigneeMemberId: v.optional(nullableString),
  startDate: v.optional(nullableString),
  dueDate: v.optional(nullableString),
  specDocId: v.optional(nullableString),
  specDocKey: v.optional(nullableString),
  docIds: v.optional(v.array(v.string())),
  docKeys: v.optional(v.array(v.string())),
  parentIssueId: v.optional(nullableString),
});

/** Fields and/or the description (ProseMirror JSON with the `baseRev` it was read at), atomically. */
export const issuesUpdate = agentMutation({
  args: {
    key: v.string(),
    operationId: v.string(),
    patch: v.optional(issuePatch),
    body: v.optional(v.object({ operationId: v.string(), baseRev: v.number(), content: v.any() })),
  },
  handler: async (ctx, args): Promise<{ rev: number; bodyRev?: number }> => {
    requireRouteScope(ctx.access, "issues.update");
    requireLogicalId(args.operationId, "operationId");
    if (args.body !== undefined) requireLogicalId(args.body.operationId, "body.operationId");
    return await updateIssueForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

const teamArgs = { teamKey: v.string() };

export const statusesList = agentQuery({
  args: teamArgs,
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "statuses.list");
    return await listStatusesForAgent(ctx, ctx.access, args);
  },
});

export const labelsList = agentQuery({
  args: teamArgs,
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "labels.list");
    return await listLabelsForAgent(ctx, ctx.access, args);
  },
});

export const projectsList = agentQuery({
  args: teamArgs,
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "projects.list");
    return await listProjectsForAgent(ctx, ctx.access, args);
  },
});

/** A project in the team, or the existing one of that name. Writes live, so it needs `publish`. */
export const projectsCreate = agentMutation({
  args: { operationId: v.string(), teamKey: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "projects.create");
    requireLogicalId(args.operationId, "operationId");
    return await createProjectForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

export const labelsCreate = agentMutation({
  args: {
    operationId: v.string(),
    teamKey: v.string(),
    name: v.string(),
    color: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "labels.create");
    requireLogicalId(args.operationId, "operationId");
    return await createLabelForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

export const teamsCreate = agentMutation({
  args: { operationId: v.string(), name: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "teams.create");
    requireLogicalId(args.operationId, "operationId");
    return await createTeamForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

// ---- Imports. See docs/features/linear-importer.md.

// Keep every argument `v.any()`: docs/features/linear-importer.md, "Consent".
export const importRecord = agentMutation({
  args: {
    operationId: v.any(),
    teamKey: v.any(),
    importSource: v.any(),
    issues: v.any(),
    people: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "import.record");
    requireLogicalId(args.operationId, "operationId");
    return await recordImport(ctx as WriteCtx, ctx.access, args);
  },
});

export const importPeople = agentQuery({
  args: { ...teamArgs, cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "import.people");
    return await listImportedPeople(ctx, ctx.access, args);
  },
});

export const importAssign = agentMutation({
  args: {
    operationId: v.string(),
    teamKey: v.string(),
    personId: v.string(),
    memberId: v.string(),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "import.assign");
    requireLogicalId(args.operationId, "operationId");
    return await assignImportedPerson(ctx as WriteCtx, ctx.access, args);
  },
});

export const importForget = agentMutation({
  args: { operationId: v.string(), teamKey: v.string(), personId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "import.forget");
    requireLogicalId(args.operationId, "operationId");
    return await forgetImportedPeople(ctx as WriteCtx, ctx.access, args);
  },
});

export const workflowGet = agentQuery({
  args: teamArgs,
  handler: async (ctx, args): Promise<WorkflowShowResult> => {
    requireRouteScope(ctx.access, "workflow.get");
    return await getWorkflow(ctx, ctx.access, args);
  },
});

export const workflowApply = agentMutation({
  args: {
    teamKey: v.string(),
    document: v.any(),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requireRouteScope(ctx.access, "workflow.apply");
    return await applyWorkflow(ctx as WriteCtx, ctx.access, {
      teamKey: args.teamKey,
      document: args.document,
      ...(args.dryRun === undefined ? {} : { dryRun: args.dryRun }),
    });
  },
});

// ---- Docs (Layer 7.5, Decision 12). `docs.list` and `docs.get` read what the key's teams, the
// `docGrants` of those teams and the agent's own drafts open; the writes never touch `ws`.

/** A page of the docs the key can read, in `DOC-<number>` order. */
export const docsList = agentQuery({
  args: {
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
    scopeKey: v.optional(v.string()),
    teamKey: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<AgentDocPage> => {
    requireRouteScope(ctx.access, "docs.list");
    return await listDocsForAgent(ctx, ctx.access, args);
  },
});

/** One doc by key (`DOC-12`): metadata, body as ProseMirror JSON with `bodyRev`, readable links. */
export const docsGet = agentQuery({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<AgentDocDetail> => {
    requireRouteScope(ctx.access, "docs.get");
    return await getDocForAgent(ctx, ctx.access, args);
  },
});

/** A live team doc with the `publish` scope, else a private draft the agent owns. Never `ws`. */
export const docsCreate = agentMutation({
  args: {
    operationId: v.string(),
    docId: v.string(),
    title: v.string(),
    scopeKey: v.optional(v.string()),
    teamKey: v.optional(v.string()),
    folderId: v.optional(v.string()),
    icon: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    status: v.optional(docStatusValidator),
    body: v.optional(v.object({ operationId: v.string(), content: v.any() })),
  },
  handler: async (ctx, args): Promise<AgentDocCreateResult> => {
    requireRouteScope(ctx.access, "docs.create");
    requireLogicalId(args.operationId, "operationId");
    if (args.body !== undefined) requireLogicalId(args.body.operationId, "body.operationId");
    return await createDocForAgent(ctx as WriteCtx, ctx.access, args);
  },
});

const docPatch = v.object({
  title: v.optional(v.string()),
  icon: v.optional(nullableString),
  status: v.optional(docStatusValidator),
  tags: v.optional(v.array(v.string())),
});

/** Properties and/or the body (ProseMirror JSON read at `baseBodyRev`); merged into a live session. */
export const docsUpdate = agentMutation({
  args: {
    key: v.string(),
    operationId: v.string(),
    patch: v.optional(docPatch),
    body: v.optional(
      v.object({
        operationId: v.string(),
        baseBodyRev: v.number(),
        content: v.any(),
        baseContent: v.optional(v.any()),
      }),
    ),
  },
  handler: async (ctx, args): Promise<AgentDocUpdateResult> => {
    requireRouteScope(ctx.access, "docs.update");
    requireLogicalId(args.operationId, "operationId");
    if (args.body !== undefined) requireLogicalId(args.body.operationId, "body.operationId");
    return await updateDocForAgent(ctx as WriteCtx, ctx.access, args, {
      merge: (doc, input) => mergeIntoOtSession(ctx, doc, input),
    });
  },
});

/** Publishes a draft this agent created to a team its key writes (never `ws`). */
export const docsPublish = agentMutation({
  args: {
    key: v.string(),
    operationId: v.string(),
    toScopeKey: v.optional(v.string()),
    teamKey: v.optional(v.string()),
    folderId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ rev: number; otEpoch: number }> => {
    requireRouteScope(ctx.access, "docs.publish");
    requireLogicalId(args.operationId, "operationId");
    const toScopeKey = (await resolveDocScope(
      ctx,
      ctx.access,
      {
        ...(args.toScopeKey === undefined ? {} : { scopeKey: args.toScopeKey }),
        ...(args.teamKey === undefined ? {} : { teamKey: args.teamKey }),
      },
      { required: true, scopeField: "toScopeKey" },
    ))!;
    const doc = await requireDocByKey(ctx, ctx.access, args.key);
    return await publishAgentDoc(
      ctx as WriteCtx,
      ctx.access,
      {
        operationId: args.operationId,
        docId: doc.id,
        toScopeKey,
        ...(args.folderId === undefined ? {} : { folderId: args.folderId }),
      },
      { beforeWrite: () => flushOtSession(ctx, doc.id, { forPublish: true }) },
    );
  },
});
