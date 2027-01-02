import { scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canAgentCreateLabel, canWrite, canWriteProject } from "../lib/policy";
import { readableTeamByKey } from "../lib/teamByKey";
import { addComment, listComments, saveBody, type CommentView } from "./children";
import { requireDocByKey, requireDocIdsByKeys } from "./agentDocs";
import {
  getIssueByKey,
  listIssueActivity,
  updateIssue,
  type IssuePatch,
  type IssueView,
} from "./issues";
import { insertLabel, listLabels, loadLabel } from "./labels";
import { createProject, listProjects, loadProject } from "./projects";
import { listStatuses } from "./statuses";
import { findReplay, type ReadCtx, type WriteCtx } from "./shared";
import { addTeam, loadTeam } from "./teams";
import { validateColor, validateName } from "./validation";

// The model functions behind the 8a.1b tracker routes: `comments.list`, `comments.create`,
// `issues.update`, `statuses.list`, `labels.list`, `projects.list`, `projects.create`,
// `labels.create` and `teams.create`. Each runs
// the function a member's public function runs; what it adds is the lookup by issue or team key, the
// 404 for anything outside the key's cut, and the actor check on a replay.

/** The team behind `teamKey`; unknown, or outside the key's cut, is `NOT_FOUND` (the same answer). */
export async function requireTeamByKey(
  ctx: ReadCtx,
  access: Access,
  teamKey: string,
): Promise<Doc<"teams">> {
  return await readableTeamByKey(ctx, access, teamKey);
}

/** The issue behind `key` the caller can read, else `NOT_FOUND`. */
async function readableIssue(ctx: ReadCtx, access: Access, key: string): Promise<IssueView> {
  const issue = await getIssueByKey(ctx, access, { key });
  if (issue === null) throw appError("NOT_FOUND", "Issue not found");
  return issue;
}

/**
 * The issue behind `key`, once the caller may write it. It runs before any replay lookup, so a
 * retry of a write the delegator can no longer make is refused instead of returning the first result.
 */
async function writableIssue(ctx: ReadCtx, access: Access, key: string): Promise<IssueView> {
  const issue = await readableIssue(ctx, access, key);
  if (!canWrite(access, issue.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  return issue;
}

/**
 * The caller's own earlier operation under `operationId`, or `null`; `CONFLICT` when the id belongs
 * to another actor or to another kind of operation.
 */
async function requireOwnOperation(
  ctx: ReadCtx,
  access: Access,
  operationId: string,
  expected: { kind: string; rootKind: string; rootId?: string; scopeKey?: string },
): Promise<Doc<"operations"> | null> {
  const earlier = await findReplay(ctx, access, operationId, expected);
  if (
    earlier !== null &&
    (earlier.actor.kind !== access.actor.kind || earlier.actor.id !== access.actor.id)
  ) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return earlier;
}

/** `comments.list`: the comments of the issue behind `key`, oldest first. */
export async function listCommentsForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { key: string },
): Promise<{ comments: CommentView[] }> {
  const issue = await readableIssue(ctx, access, input.key);
  return { comments: await listComments(ctx, access, { rootKind: "issue", rootId: issue.id }) };
}

/** `issues.activity` page size: at most this many entries, 50 by default. */
export const AGENT_ACTIVITY_MAX_LIMIT = 200;
const AGENT_ACTIVITY_DEFAULT_LIMIT = 50;

export type AgentActivityEntry = Awaited<ReturnType<typeof listIssueActivity>>[number];

/**
 * `issues.activity`: the history of the issue behind `key`, newest revision first. `sinceRev` keeps
 * only operations with `rev > sinceRev`; `truncated` says more entries than `limit` matched, so the
 * caller narrows the window instead of assuming it saw everything. An unknown key, or one in a team
 * the key cannot read, is `NOT_FOUND`.
 */
export async function listActivityForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { key: string; sinceRev?: number; limit?: number },
): Promise<{ activity: AgentActivityEntry[]; truncated: boolean }> {
  const { sinceRev, limit = AGENT_ACTIVITY_DEFAULT_LIMIT } = input;
  if (sinceRev !== undefined && (!Number.isInteger(sinceRev) || sinceRev < 0)) {
    throw appError("VALIDATION", "sinceRev must be an integer of 0 or more", {
      field: "sinceRev",
      reason: "range",
    });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > AGENT_ACTIVITY_MAX_LIMIT) {
    throw appError("VALIDATION", `limit must be an integer from 1 to ${AGENT_ACTIVITY_MAX_LIMIT}`, {
      field: "limit",
      reason: "range",
    });
  }
  const issue = await readableIssue(ctx, access, input.key);
  // One extra entry tells whether the window was full without a second read.
  const entries = await listIssueActivity(ctx, access, {
    issueId: issue.id,
    limit: limit + 1,
    ...(sinceRev === undefined ? {} : { sinceRev }),
  });
  return { activity: entries.slice(0, limit), truncated: entries.length > limit };
}

/** `comments.create`: appends a plain-text comment authored by the agent. A retry returns the first one. */
export async function createCommentForAgent(
  ctx: WriteCtx,
  access: Access,
  input: { key: string; operationId: string; body: string; parentCommentId?: string },
): Promise<{ commentId: string }> {
  const issue = await writableIssue(ctx, access, input.key);
  return await addComment(ctx, access, {
    operationId: input.operationId,
    rootKind: "issue",
    rootId: issue.id,
    body: input.body,
    ...(input.parentCommentId === undefined ? {} : { parentCommentId: input.parentCommentId }),
  });
}

export type AgentIssuePatch = Pick<
  IssuePatch,
  | "title"
  | "statusId"
  | "priority"
  | "labelIds"
  | "projectId"
  | "sprintId"
  | "assigneeMemberId"
  | "startDate"
  | "dueDate"
  | "specDocId"
  | "docIds"
  | "parentIssueId"
> & {
  /** The spec document by key (`DOC-3`), resolved to `specDocId`; `null` clears it. Not with `specDocId`. */
  specDocKey?: string | null;
  docKeys?: string[];
};

/**
 * The patch `updateIssue` takes: `specDocKey` becomes `specDocId` through `requireDocByKey` (an
 * unknown or unreadable doc is `NOT_FOUND`, so the field does not tell which docs exist), `null`
 * clears the link, and sending both `specDocId` and `specDocKey` is `VALIDATION`.
 */
async function resolveIssuePatch(
  ctx: ReadCtx,
  access: Access,
  patch: AgentIssuePatch,
): Promise<IssuePatch> {
  const { specDocKey, docKeys, ...resolved }: AgentIssuePatch = patch;
  const next: IssuePatch = resolved;
  if (specDocKey !== undefined) {
    next.specDocId =
      specDocKey === null ? null : (await requireDocByKey(ctx, access, specDocKey)).id;
  }
  if (docKeys !== undefined) next.docIds = await requireDocIdsByKeys(ctx, access, docKeys);
  return next;
}

function requireOneDocForm(patch: AgentIssuePatch | undefined): void {
  if (patch?.specDocId !== undefined && patch.specDocKey !== undefined) {
    throw appError("VALIDATION", "Send specDocId or specDocKey, not both", { field: "specDocKey" });
  }
  if (patch?.docIds !== undefined && patch.docKeys !== undefined) {
    throw appError("VALIDATION", "Send docIds or docKeys, not both", { field: "docKeys" });
  }
}

/**
 * `issues.update`: the patch through `updateIssue`, then the description through `saveBody`, in the
 * caller's one mutation. A stale `baseRev` throws `CONFLICT` after the patch ran, which rolls back
 * the whole mutation: neither the fields nor the description change. A retry replays both writes.
 * Returns the issue's `rev` and, when a description was sent, its new `bodyRev` (the next `baseRev`).
 * A patch that changes nothing records no operation, so retrying it later is a fresh edit (as for a member).
 */
export async function updateIssueForAgent(
  ctx: WriteCtx,
  access: Access,
  input: {
    key: string;
    operationId: string;
    patch?: AgentIssuePatch;
    body?: { operationId: string; baseRev: number; content: unknown };
  },
): Promise<{ rev: number; bodyRev?: number }> {
  if (input.patch === undefined && input.body === undefined) {
    throw appError("VALIDATION", "Send a patch, a description, or both", { field: "patch" });
  }
  if (input.patch !== undefined && input.body?.operationId === input.operationId) {
    throw appError("VALIDATION", "body.operationId must differ from operationId", {
      field: "body",
    });
  }
  requireOneDocForm(input.patch);
  const issue = await writableIssue(ctx, access, input.key);
  // A description is refused on an archived issue like a patch is (`applyIssueUpdate`); `saveBody` alone is not.
  if (input.body !== undefined && issue.archivedAt !== undefined) {
    throw appError("CONFLICT", "The issue is archived");
  }

  let rev = issue.rev;
  if (input.patch !== undefined) {
    await requireOwnOperation(ctx, access, input.operationId, {
      kind: "update",
      rootKind: "issue",
      rootId: issue.id,
    });
    ({ rev } = await updateIssue(ctx, access, {
      operationId: input.operationId,
      issueId: issue.id,
      patch: await resolveIssuePatch(ctx, access, input.patch),
    }));
  }
  let bodyRev: number | undefined;
  if (input.body !== undefined) {
    ({ rev: bodyRev } = await saveBody(ctx, access, {
      operationId: input.body.operationId,
      rootKind: "issue",
      rootId: issue.id,
      baseRev: input.body.baseRev,
      content: input.body.content,
    }));
  }
  return { rev, ...(bodyRev === undefined ? {} : { bodyRev }) };
}

/** `statuses.list`: the statuses of the team behind `teamKey`. */
export async function listStatusesForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { teamKey: string },
) {
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  return { statuses: await listStatuses(ctx, access, { teamId: team.id }) };
}

/** `labels.list`: the team's labels and the workspace's, never another team's. */
export async function listLabelsForAgent(ctx: ReadCtx, access: Access, input: { teamKey: string }) {
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const keep = new Set<string>([scopeKey.ws(), scopeKey.team(team.id)]);
  const labels = (await listLabels(ctx, access)).filter((row) => keep.has(row.scopeKey));
  return { labels };
}

/** `projects.list`: the team's projects and the workspace's, never another team's. */
export async function listProjectsForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { teamKey: string },
) {
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const keep = new Set<string>([scopeKey.ws(), scopeKey.team(team.id)]);
  const projects = (await listProjects(ctx, access)).filter((row) => keep.has(row.scopeKey));
  return { projects };
}

/**
 * `projects.create`: a planned project in the team, or the one that already has this name there or in
 * the workspace (`created: false`). Agents pick a project by name, so a second one with the same name
 * would make that name ambiguous for every later write. Two projects that already share the name are
 * `VALIDATION` with their ids. Never creates in the `ws` scope.
 */
export async function createProjectForAgent(
  ctx: WriteCtx,
  access: Access,
  input: { teamKey: string; operationId: string; name: string },
): Promise<{ projectId: string; name: string; scopeKey: string; created: boolean }> {
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const scope = scopeKey.team(team.id);
  if (!canWriteProject(access, scope)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const replay = await requireOwnOperation(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "project",
    scopeKey: scope,
  });
  if (replay !== null) {
    const row = await loadProject(ctx, access, replay.entityId);
    return { projectId: row.id, name: row.name, scopeKey: row.scopeKey, created: true };
  }
  const name = validateName(input.name, "name");
  const wanted = name.toLowerCase();
  const { projects } = await listProjectsForAgent(ctx, access, { teamKey: input.teamKey });
  const sameName = projects.filter((row) => row.name.toLowerCase() === wanted);
  // See docs/features/agents.md (Decisions, projects.create).
  const inTeam = sameName.filter((row) => row.scopeKey === scope);
  const matches = inTeam.length > 0 ? inTeam : sameName;
  if (matches.length > 1) {
    const ids = matches.map((row) => row.id).join(", ");
    throw appError("VALIDATION", `Several projects are named "${name}"; use an id: ${ids}`, {
      field: "name",
      reason: "ambiguous_name",
    });
  }
  const existing = matches[0];
  if (existing !== undefined) {
    return {
      projectId: existing.id,
      name: existing.name,
      scopeKey: existing.scopeKey,
      created: false,
    };
  }
  const { projectId } = await createProject(ctx, access, {
    operationId: input.operationId,
    scopeKey: scope,
    name,
  });
  return { projectId, name, scopeKey: scope, created: true };
}

/** The color of a label created without one: the Linear importer's. */
const DEFAULT_LABEL_COLOR = "#808080";

export type AgentLabelResult = {
  labelId: string;
  name: string;
  color: string;
  scopeKey: string;
  created: boolean;
};

/**
 * `labels.create`: a label in the team, or the one that already has this name there or in the
 * workspace (`created: false`), like `projects.create`. Never creates in the `ws` scope.
 */
export async function createLabelForAgent(
  ctx: WriteCtx,
  access: Access,
  input: { teamKey: string; operationId: string; name: string; color?: string },
): Promise<AgentLabelResult> {
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const scope = scopeKey.team(team.id);
  if (!canAgentCreateLabel(access, scope)) {
    throw appError("FORBIDDEN", "Team lead role required");
  }
  const replay = await requireOwnOperation(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "label",
    scopeKey: scope,
  });
  if (replay !== null) {
    const row = await loadLabel(ctx, access, replay.entityId);
    return {
      labelId: row.id,
      name: row.name,
      color: row.color,
      scopeKey: row.scopeKey,
      created: true,
    };
  }
  const name = validateName(input.name, "name");
  const color = validateColor(input.color ?? DEFAULT_LABEL_COLOR);
  const wanted = name.toLowerCase();
  const { labels } = await listLabelsForAgent(ctx, access, { teamKey: input.teamKey });
  const sameName = labels.filter((row) => row.name.toLowerCase() === wanted);
  const inTeam = sameName.filter((row) => row.scopeKey === scope);
  const matches = inTeam.length > 0 ? inTeam : sameName;
  if (matches.length > 1) {
    const ids = matches.map((row) => row.id).join(", ");
    throw appError("VALIDATION", `Several labels are named "${name}"; use an id: ${ids}`, {
      field: "name",
      reason: "ambiguous_name",
    });
  }
  const existing = matches[0];
  if (existing !== undefined) {
    return {
      labelId: existing.id,
      name: existing.name,
      color: existing.color,
      scopeKey: existing.scopeKey,
      created: false,
    };
  }
  const { labelId } = await insertLabel(ctx, access, {
    operationId: input.operationId,
    scopeKey: scope,
    name,
    color,
  });
  return { labelId, name, color, scopeKey: scope, created: true };
}

/** `teams.create`: a team led by the key's delegator. A retry returns the same team. */
export async function createTeamForAgent(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; name: string; key: string },
): Promise<{ teamId: string; name: string; key: string }> {
  // First: a refused key learns nothing about earlier operations or taken keys.
  const writers = ctx.sys.newAgentTeam();
  const replay = await requireOwnOperation(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "team",
  });
  if (replay !== null) {
    const team = await loadTeam(ctx, access, replay.rootId);
    return { teamId: team.id, name: team.name, key: team.key };
  }
  return await addTeam(ctx, access, input, {
    ...writers,
    stamp: {
      teamOperationId: input.operationId,
      ...(access.onBehalfOf === undefined ? {} : { onBehalfOf: access.onBehalfOf }),
      ...(access.source === undefined ? {} : { source: access.source }),
    },
  });
}

export type AgentTeamContext = {
  teamKey: string;
  teamId: string;
  statuses: Awaited<ReturnType<typeof listStatuses>>;
  /** Labels of this team only; the workspace's are in `AgentContext.workspace`. */
  labels: Awaited<ReturnType<typeof listLabels>>;
  /** Projects of this team only; the workspace's are in `AgentContext.workspace`. */
  projects: Awaited<ReturnType<typeof listProjects>>;
};

export type AgentContext = {
  /** Labels and projects of the `ws` scope, shared by every team, listed once. */
  workspace: {
    labels: Awaited<ReturnType<typeof listLabels>>;
    projects: Awaited<ReturnType<typeof listProjects>>;
  };
  teams: AgentTeamContext[];
};

/**
 * `agent.whoami` with `includeContext`: what the three list routes would answer for each of `teams`,
 * in one read. The labels and projects are read once and split by scope, so a team's lists hold its
 * own rows only (never another team's, never the workspace's twice); every row still comes through
 * the caller's policy db. The route checks the `read` scope before it calls this.
 */
export async function listContextForAgent(
  ctx: ReadCtx,
  access: Access,
  teams: readonly { id: string; key: string }[],
): Promise<AgentContext> {
  const labels = await listLabels(ctx, access);
  const projects = await listProjects(ctx, access);
  const result: AgentTeamContext[] = [];
  for (const team of teams) {
    const scope = scopeKey.team(team.id);
    result.push({
      teamKey: team.key,
      teamId: team.id,
      statuses: await listStatuses(ctx, access, { teamId: team.id }),
      labels: labels.filter((row) => row.scopeKey === scope),
      projects: projects.filter((row) => row.scopeKey === scope),
    });
  }
  return {
    workspace: {
      labels: labels.filter((row) => row.scopeKey === scopeKey.ws()),
      projects: projects.filter((row) => row.scopeKey === scopeKey.ws()),
    },
    teams: result,
  };
}
