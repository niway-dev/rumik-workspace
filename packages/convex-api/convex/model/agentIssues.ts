import { formatBranchName, resolveAutoStartStatus } from "@rumik/domain/git";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { normalizeIssueDocIdsForCreate } from "../lib/issueDocLinks";
import { formatIssueKey } from "../lib/issueKey";
import type { Access } from "../lib/guard";
import { canWrite } from "../lib/policy";
import { appendChangesetOp, createChangeset, publishChangeset } from "./changesets";
import type { ChangesetOpInput, PublishHooks } from "./changesets";
import { getBody } from "./children";
import { getDoc } from "./docs";
import {
  applyIssueUpdate,
  createIssue,
  getIssueByKey,
  loadIssue,
  operationMeta,
  toIssueView,
  validateSpecDocId,
  workspaceOf,
  type IssuePatch,
  type IssueView,
} from "./issues";
import { requireDocByKey, requireDocIdsByKeys } from "./agentDocs";
import { requireTeamByKey } from "./agentTracker";
import { claimLease, findLeaseRow, toLeaseView, type LeaseView } from "./leases";
import { loadStatus } from "./statuses";
import { loadTeam } from "./teams";
import { findReplay, requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";

// The reads behind `issues.list` and `issues.get` (plain reads, run through the caller's guarded
// `ctx.db`, so an unreadable row is absent) and the agent write handlers below them: `issues.start`,
// `issues.create`, `drafts.create` and `drafts.publish`.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** Rows read per index query. */
const BATCH = 100;
/** Rows one call examines before it returns a cursor, so a sparse filter cannot scan a whole team. */
const SCAN_CAP = 500;
const MAX_TEXT = 200;

type StatusCategory = Doc<"statuses">["category"];
type Position = { sortKey: string; id: string };

function invalidCursor(): never {
  throw appError("VALIDATION", "cursor is not valid", { field: "cursor" });
}

function encodeCursor(position: Position): string {
  return btoa(JSON.stringify(position)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string): Position {
  try {
    const base64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(base64)) as Partial<Position> | null;
    if (typeof parsed?.sortKey === "string" && typeof parsed.id === "string") {
      return { sortKey: parsed.sortKey, id: parsed.id };
    }
  } catch {
    // Falls through to the refusal below.
  }
  return invalidCursor();
}

async function requireTeamStatusId(ctx: ReadCtx, access: Access, teamId: string, statusId: string) {
  let status: Doc<"statuses">;
  try {
    status = await loadStatus(ctx, access, statusId);
  } catch {
    throw appError("VALIDATION", "The status does not exist", { field: "statusId" });
  }
  if (status.teamId !== teamId) {
    throw appError("VALIDATION", "The status belongs to another team", { field: "statusId" });
  }
  return status;
}

function validateLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw appError("VALIDATION", `limit must be a whole number from 1 to ${MAX_LIMIT}`, {
      field: "limit",
    });
  }
  return limit;
}

/** The lower-cased search text: trimmed, 1 to 200 characters; `null` when the caller sent none. */
function validateText(text: string | undefined): string | null {
  if (text === undefined) return null;
  const trimmed = text.trim().toLowerCase();
  if (trimmed.length < 1 || trimmed.length > MAX_TEXT) {
    throw appError("VALIDATION", `text must be 1 to ${MAX_TEXT} characters`, { field: "text" });
  }
  return trimmed;
}

/** A title containing `text`, or the issue key equal to it (both case-insensitive). */
function matchesText(row: Doc<"issues">, prefixes: readonly string[], text: string): boolean {
  return (
    row.title.toLowerCase().includes(text) ||
    prefixes.some((prefix) => formatIssueKey(prefix, row.number).toLowerCase() === text)
  );
}

export type IssuePage = { issues: IssueView[]; nextCursor: string | null };

/**
 * The next `BATCH` live issues of a team after `from`, in `(sortKey, id)` order: first the rows
 * tied with the cursor's sort key, then the ones past it. A shorter batch ends the team.
 */
async function liveIssuesAfter(
  ctx: ReadCtx,
  access: Access,
  teamId: string,
  from: Position | null,
): Promise<Doc<"issues">[]> {
  const issues = () => ctx.db.query("issues");
  if (from === null) {
    return await issues()
      .withIndex("by_ws_team_archived_sort_id", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("teamId", teamId).eq("archivedAt", undefined),
      )
      .take(BATCH);
  }
  const tied = await issues()
    .withIndex("by_ws_team_archived_sort_id", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("teamId", teamId)
        .eq("archivedAt", undefined)
        .eq("sortKey", from.sortKey)
        .gt("id", from.id),
    )
    .take(BATCH);
  if (tied.length === BATCH) return tied;
  const later = await issues()
    .withIndex("by_ws_team_archived_sort_id", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("teamId", teamId)
        .eq("archivedAt", undefined)
        .gt("sortKey", from.sortKey),
    )
    .take(BATCH - tied.length);
  return [...tied, ...later];
}

/**
 * One page of a team's live issues in sort-key order. The cursor is the opaque last position read
 * (`sortKey` and logical id), so a page never repeats or skips a row that stays put. A filter can
 * leave a batch short, so reading continues until `limit` issues match, the team ends, or
 * `SCAN_CAP` rows were examined (a cursor is returned then even if the page is short).
 */
export async function listTeamIssuesPage(
  ctx: ReadCtx,
  access: Access,
  input: {
    teamKey: string;
    statusId?: string;
    statusCategory?: StatusCategory;
    text?: string;
    cursor?: string;
    limit?: number;
  },
): Promise<IssuePage> {
  if (input.statusId !== undefined && input.statusCategory !== undefined) {
    throw appError("VALIDATION", "Send statusId or statusCategory, not both", {
      field: "statusId",
    });
  }
  const limit = validateLimit(input.limit);
  const text = validateText(input.text);
  let after = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const workspace = await workspaceOf(ctx, access);
  // `issues.get` also resolves a key under a previous prefix, so the exact-key match does too.
  const prefixes = [workspace.issuePrefix, ...workspace.previousPrefixes];

  if (input.statusId !== undefined) {
    await requireTeamStatusId(ctx, access, team.id, input.statusId);
  }
  let categoryOf: Map<string, StatusCategory> | null = null;
  if (input.statusCategory !== undefined) {
    const statuses = await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
      .collect();
    categoryOf = new Map(statuses.map((status) => [status.id, status.category]));
  }

  const matches: { row: Doc<"issues">; position: Position }[] = [];
  let scanned = 0;
  let exhausted = false;
  let lastScanned: Position | null = after;
  while (matches.length <= limit && scanned < SCAN_CAP && !exhausted) {
    const rows = await liveIssuesAfter(ctx, access, team.id, after);
    for (const row of rows) {
      scanned++;
      const position = { sortKey: row.sortKey, id: row.id };
      lastScanned = position;
      after = position;
      if (input.statusId !== undefined && row.statusId !== input.statusId) continue;
      if (categoryOf !== null && categoryOf.get(row.statusId) !== input.statusCategory) continue;
      if (text !== null && !matchesText(row, prefixes, text)) continue;
      matches.push({ row, position });
      if (matches.length > limit) break;
    }
    if (rows.length < BATCH) exhausted = true;
  }

  const page = matches.slice(0, limit);
  let nextCursor: string | null = null;
  if (matches.length > limit) {
    nextCursor = encodeCursor(page[limit - 1]!.position);
  } else if (!exhausted && lastScanned !== null) {
    nextCursor = encodeCursor(lastScanned);
  }
  return {
    issues: page.map(({ row }) => toIssueView(row, workspace.issuePrefix)),
    nextCursor,
  };
}

export type IssueForAgent = {
  issue: IssueView;
  lease: LeaseView | null;
  description: { doc: unknown; bodyRev: number } | null;
  branchName: string;
  docs?: LinkedDoc[];
};

export type LinkedDoc = { id: string; key: string };

async function linkedDocs(ctx: ReadCtx, access: Access, issue: IssueView): Promise<LinkedDoc[]> {
  const ids = [
    ...(issue.specDocId === undefined ? [] : [issue.specDocId]),
    ...(issue.docIds ?? []),
  ];
  const found = await Promise.all(ids.map((docId) => getDoc(ctx, access, { docId })));
  return found.flatMap((doc) => (doc === null ? [] : [{ id: doc.id, key: doc.key }]));
}

/**
 * The issue behind `key` with what an agent needs to start work: the live lease holder (never its
 * secrets), the description as stored ProseMirror JSON with its `bodyRev`, and the branch name.
 * An unknown key, or an issue the caller cannot read, is `NOT_FOUND`.
 */
export async function getIssueForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { key: string },
): Promise<IssueForAgent> {
  const issue = await getIssueByKey(ctx, access, input);
  if (issue === null) throw appError("NOT_FOUND", "Issue not found");

  const leaseRow = await findLeaseRow(ctx, access, issue.id);
  const lease =
    leaseRow?.holder !== undefined && leaseRow.holder.expiresAt > Date.now()
      ? toLeaseView(leaseRow)
      : null;

  const body = await getBody(ctx, access, { rootKind: "issue", rootId: issue.id });
  const description = body === null ? null : { doc: body.content, bodyRev: body.rev };

  const branchName = await branchNameFor(ctx, access, issue);
  const docs = await linkedDocs(ctx, access, issue);
  return { issue, lease, description, branchName, ...(docs.length === 0 ? {} : { docs }) };
}

/**
 * The branch name for an issue: the workspace template, the issue's label names, its team key and
 * the optional explicit type. The one place both `issues.get` and `issues.start` compute it.
 */
async function branchNameFor(
  ctx: ReadCtx,
  access: Access,
  issue: IssueView,
  typeOverride?: string,
): Promise<string> {
  const workspace = await workspaceOf(ctx, access);
  const team = await loadTeam(ctx, access, issue.teamId);
  const labelNames: string[] = [];
  for (const labelId of issue.labelIds) {
    const label = await ctx.db
      .query("labels")
      .withIndex("by_logical_id", (q) => q.eq("id", labelId))
      .first();
    if (label !== null) labelNames.push(label.name);
  }
  return formatBranchName({
    key: issue.key,
    title: issue.title,
    labelNames,
    teamKey: team.key,
    ...(workspace.branchNameTemplate ? { template: workspace.branchNameTemplate } : {}),
    ...(typeOverride === undefined ? {} : { typeOverride }),
  });
}

export type StartedIssue = { issue: IssueView; branchName: string; lease: LeaseView };

/**
 * `issues.start`, in the caller's one mutation: claims the issue's lease, then (unless the claim
 * was a retry) assigns the delegator when nobody is assigned and moves a backlog or unstarted issue
 * to the team's first started status, as ONE update. An issue already started or beyond is claimed
 * without moving. Any refusal (unknown key, archived, leased, bad `runUrl` or TTL) throws before or
 * rolls back the whole mutation, so nothing is written. `leaseTokenHash` is the hash of the token.
 */
export async function startIssue(
  ctx: WriteCtx,
  access: Access,
  input: {
    key: string;
    operationId: string;
    leaseTokenHash: string;
    ttlMinutes?: number;
    runUrl?: string;
    typeOverride?: string;
    ifStatusId?: string;
  },
): Promise<StartedIssue> {
  const found = await getIssueByKey(ctx, access, { key: input.key });
  if (found === null) throw appError("NOT_FOUND", "Issue not found");
  const issue = await loadIssue(ctx, access, found.id);

  const { lease, replayed } = await claimLease(ctx, access, {
    issue,
    operationId: input.operationId,
    tokenHash: input.leaseTokenHash,
    ...(input.ttlMinutes === undefined ? {} : { ttlMinutes: input.ttlMinutes }),
    ...(input.runUrl === undefined ? {} : { runUrl: input.runUrl }),
  });

  if (!replayed) {
    if (input.ifStatusId !== undefined && issue.statusId !== input.ifStatusId) {
      throw appError("CONFLICT", "The issue is no longer in that status", { reason: "status" });
    }
    const patch: IssuePatch = {};
    if (issue.assigneeMemberId === undefined && access.onBehalfOf !== undefined) {
      patch.assigneeMemberId = access.onBehalfOf.id;
    }
    const statuses = await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("teamId", issue.teamId),
      )
      .collect();
    const current = statuses.find((status) => status.id === issue.statusId);
    if (current !== undefined) {
      const next = resolveAutoStartStatus(
        current.category,
        statuses.filter((status) => status.archivedAt === undefined),
      );
      if (next !== null && next !== issue.statusId) patch.statusId = next;
    }
    if (Object.keys(patch).length > 0) {
      await applyIssueUpdate(
        ctx,
        access,
        { issueId: issue.id, patch },
        operationMeta(access, `${input.operationId}:issue`),
      );
    }
  }

  const workspace = await workspaceOf(ctx, access);
  const view = toIssueView(await loadIssue(ctx, access, issue.id), workspace.issuePrefix);
  return {
    issue: view,
    branchName: await branchNameFor(ctx, access, view, input.typeOverride),
    lease,
  };
}

const DEFAULT_DRAFT_NAME = "Agent draft";

export type AgentIssueFields = {
  statusId?: string;
  priority?: number;
  labelIds?: string[];
  assigneeMemberId?: string;
  projectId?: string;
  parentIssueId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  sortKey?: string;
  /** The document that specifies the issue, by id; every member of the issue's team must be able to read it. */
  specDocId?: string;
  /** The same document by key (`DOC-3`); not with `specDocId`. */
  specDocKey?: string;
  docIds?: string[];
  docKeys?: string[];
  /** The description as ProseMirror JSON text; a draft holds at most 64 KiB and no uploaded image. */
  descriptionJson?: string;
};

/**
 * `replayed`: an earlier call with this `operationId` answered. `deleted`: since then the issue went
 * to the Trash or was purged, or its draft was discarded.
 */
export type AgentCreateResult = (
  | { draft: false; issueId: string; number: number; key: string }
  | { draft: true; changesetId: string }
) & { replayed?: true; deleted?: true };

/**
 * `issues.create`. A key with `publish` creates the live issue (a retry returns the first result).
 * Any other key writes a changeset in the delegator's `user:` scope holding one `create` op, and a
 * retry finds that changeset again through the op that carries the caller's `operationId`.
 * `specDocKey` is resolved to `specDocId` first (`requireDocByKey`: unknown and unreadable docs
 * look alike); both paths then check that the whole team can read the doc, and the changeset
 * checks `descriptionJson` as it does for a member's draft.
 */
export async function createIssueForAgent(
  ctx: WriteCtx,
  access: Access,
  input: AgentIssueFields & {
    operationId: string;
    issueId: string;
    teamKey: string;
    title: string;
  },
): Promise<AgentCreateResult> {
  const { teamKey, operationId, issueId, title, specDocKey, docKeys, ...fields } = input;
  if (specDocKey !== undefined && fields.specDocId !== undefined) {
    throw appError("VALIDATION", "Send specDocId or specDocKey, not both", { field: "specDocKey" });
  }
  if (docKeys !== undefined && fields.docIds !== undefined) {
    throw appError("VALIDATION", "Send docIds or docKeys, not both", { field: "docKeys" });
  }
  const team = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId).eq("key", teamKey))
    .first();
  if (team === null) throw appError("NOT_FOUND", "Team not found");
  if (!canWrite(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }

  if (specDocKey !== undefined) {
    fields.specDocId = (await requireDocByKey(ctx, access, specDocKey)).id;
  }
  if (docKeys !== undefined) {
    fields.docIds = await requireDocIdsByKeys(ctx, access, docKeys);
  }

  if (access.agentKey?.scopes.includes("publish") === true) {
    // Before the write: afterwards every call would find the operation.
    const replay = await findReplay(ctx, access, operationId, {
      kind: "create",
      rootKind: "issue",
      rootId: issueId,
      scopeKey: scopeKey.team(team.id),
    });
    const created = await createIssue(ctx, access, {
      ...fields,
      operationId,
      issueId,
      teamId: team.id,
      title,
    });
    if (replay === null) return { draft: false, ...created };
    const row = await ctx.sys.issueScope(issueId, access.workspaceId);
    const gone = row.kind !== "own" || row.deletedAt !== undefined || row.purging === true;
    return { draft: false, ...created, replayed: true, ...(gone ? { deleted: true } : {}) };
  }

  const earlier = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  if (earlier !== null) {
    const patch = earlier.patch as {
      targetId?: unknown;
      opType?: unknown;
      targetScopeKey?: unknown;
    };
    if (
      earlier.workspaceId === access.workspaceId &&
      earlier.rootKind === "changeset" &&
      earlier.entityKind === "changesetOp" &&
      earlier.actor.id === access.actor.id &&
      patch.opType === "create" &&
      patch.targetId === issueId &&
      patch.targetScopeKey === scopeKey.team(team.id)
    ) {
      const deleted = await draftIssueIsGone(ctx, access, issueId, earlier.rootId);
      return {
        draft: true,
        changesetId: earlier.rootId,
        replayed: true,
        ...(deleted ? { deleted: true } : {}),
      };
    }
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }

  requireLogicalId(operationId, "operationId");
  // A draft is published later, but a doc the team cannot read now can only fail then.
  if (fields.specDocId !== undefined) await validateSpecDocId(ctx, fields.specDocId, team.id);
  const docIds = await normalizeIssueDocIdsForCreate(ctx, team.id, {
    ...(fields.docIds === undefined ? {} : { docIds: fields.docIds }),
    ...(fields.specDocId === undefined ? {} : { specDocId: fields.specDocId }),
  });
  if (docIds === undefined) delete fields.docIds;
  else fields.docIds = docIds;
  const changesetId = newLogicalId();
  await createChangeset(ctx, access, {
    operationId: newLogicalId(),
    changesetId,
    name: DEFAULT_DRAFT_NAME,
  });
  await appendChangesetOp(ctx, access, {
    operationId,
    changesetId,
    op: {
      opType: "create",
      targetKind: "issue",
      targetId: issueId,
      targetScopeKey: scopeKey.team(team.id),
      patch: { ...fields, issueId, teamId: team.id, title },
    },
  });
  return { draft: true, changesetId };
}

/** The draft path's `deleted`: an open draft has no issue yet and is not deleted. */
async function draftIssueIsGone(
  ctx: WriteCtx,
  access: Access,
  issueId: string,
  changesetId: string,
): Promise<boolean> {
  const row = await ctx.sys.issueScope(issueId, access.workspaceId);
  if (row.kind === "own") return row.deletedAt !== undefined || row.purging === true;
  // No row: a published issue that was purged keeps its `create` operation.
  const operations = await ctx.sys.db
    .query("operations")
    .withIndex("by_ws_root", (q) => q.eq("workspaceId", access.workspaceId).eq("rootId", issueId))
    .collect();
  if (operations.some((op) => op.rootKind === "issue" && op.kind === "create")) return true;
  const changeset = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", changesetId))
    .first();
  return changeset?.status === "discarded";
}

/**
 * Whether `changesetId` exists and this agent created it, from the changeset's own `create`
 * operation (`sys.db`, which sees every row) so a draft the agent cannot read (the delegator's, or
 * another agent's) is told apart from one that does not exist. `false`: unknown id or another
 * workspace's; a changeset created by someone else is `FORBIDDEN` (`agent`).
 */
async function requireOwnChangeset(
  ctx: WriteCtx,
  access: Access,
  changesetId: string,
): Promise<boolean> {
  // Stops at the `create`, the root's first operation: the later ones carry whole op rows.
  let created: Doc<"operations"> | undefined;
  for await (const op of ctx.sys.db
    .query("operations")
    .withIndex("by_ws_root", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("rootId", changesetId),
    )) {
    if (op.rootKind === "changeset" && op.kind === "create") {
      created = op;
      break;
    }
  }
  if (created === undefined) return false;
  if (created.actor.kind !== "agent" || created.actor.id !== access.actor.id) {
    throw appError("FORBIDDEN", "This agent did not create that changeset", { reason: "agent" });
  }
  return true;
}

/**
 * `drafts.create`: appends `op` to the agent's changeset `changesetId`, creating the changeset
 * (owned by the delegator, `createdBy` the agent) when it does not exist. Never touches a changeset
 * this agent did not create. The op's own id is `operationId`, so a retry replays.
 */
export async function appendAgentDraftOp(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; changesetId: string; name?: string; op: ChangesetOpInput },
): Promise<{ changesetId: string; opCount: number }> {
  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.changesetId, "changesetId");
  if (input.op.opType === "archive") {
    throw appError("VALIDATION", "drafts.create takes create and update operations", {
      field: "opType",
    });
  }
  if (!(await requireOwnChangeset(ctx, access, input.changesetId))) {
    await createChangeset(ctx, access, {
      operationId: newLogicalId(),
      changesetId: input.changesetId,
      name: input.name ?? DEFAULT_DRAFT_NAME,
    });
  }
  await appendChangesetOp(ctx, access, {
    operationId: input.operationId,
    changesetId: input.changesetId,
    op: input.op,
  });
  const changeset = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", input.changesetId))
    .first();
  return { changesetId: input.changesetId, opCount: changeset?.opCount ?? 0 };
}

/**
 * `drafts.publish`: publishes a changeset this agent created, through the same re-check a member's
 * publish runs (`CONFLICT` `stale`, `ACCESS_LOST`). A retry with the same `operationId` replays.
 */
export async function publishAgentDraft(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; changesetId: string },
  hooks: PublishHooks = {},
) {
  if (!(await requireOwnChangeset(ctx, access, input.changesetId))) {
    throw appError("NOT_FOUND", "Changeset not found");
  }
  return await publishChangeset(ctx, access, input, hooks);
}
