import { formatBranchName, resolveAutoStartStatus } from "@rumik/domain/git";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { getBody } from "./children";
import {
  applyIssueUpdate,
  getIssueByKey,
  loadIssue,
  operationMeta,
  requireReadableTeam,
  toIssueView,
  workspaceOf,
  type IssuePatch,
  type IssueView,
} from "./issues";
import { claimLease, findLeaseRow, toLeaseView, type LeaseView } from "./leases";
import { loadTeam } from "./teams";
import type { ReadCtx, WriteCtx } from "./shared";

// The reads behind `issues.list` and `issues.get`. They run for an agent through its guarded `ctx.db`
// (an unreadable row is absent), and they are plain reads: nothing here is agent-only.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** Rows read per index query. */
const BATCH = 100;
/** Rows one call examines before it returns a cursor, so a sparse filter cannot scan a whole team. */
const SCAN_CAP = 500;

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

function validateLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw appError("VALIDATION", `limit must be a whole number from 1 to ${MAX_LIMIT}`, {
      field: "limit",
    });
  }
  return limit;
}

export type IssuePage = { issues: IssueView[]; nextCursor: string | null };

/**
 * One page of a team's live issues in sort-key order. The cursor is the opaque last position read
 * (`sortKey` and logical id), so a page never repeats or skips a row that stays put. A filter can
 * leave a batch short, so reading continues until `limit` issues match, the team ends, or
 * `SCAN_CAP` rows were examined (a cursor is returned then even if the page is short).
 */
export async function listTeamIssuesPage(
  ctx: ReadCtx,
  access: Access,
  input: { teamKey: string; statusCategory?: StatusCategory; cursor?: string; limit?: number },
): Promise<IssuePage> {
  const limit = validateLimit(input.limit);
  let after = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const team = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId).eq("key", input.teamKey))
    .first();
  if (team === null) throw appError("NOT_FOUND", "Team not found");
  await requireReadableTeam(ctx, access, team.id);
  const workspace = await workspaceOf(ctx, access);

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
    const from = after;
    const rows = await ctx.db
      .query("issues")
      .withIndex("by_ws_team_sort", (q) => {
        const base = q.eq("workspaceId", access.workspaceId).eq("teamId", team.id);
        return from === null ? base : base.gte("sortKey", from.sortKey);
      })
      .take(BATCH);
    // Rows tied on the cursor's sort key come back in a stable order: skip up to the cursor's row.
    let skipping = from !== null;
    let fresh = 0;
    for (const row of rows) {
      if (skipping && from !== null) {
        if (row.sortKey === from.sortKey) {
          if (row.id === from.id) skipping = false;
          continue;
        }
        skipping = false;
      }
      fresh++;
      scanned++;
      const position = { sortKey: row.sortKey, id: row.id };
      lastScanned = position;
      after = position;
      if (row.archivedAt !== undefined) continue;
      if (categoryOf !== null && categoryOf.get(row.statusId) !== input.statusCategory) continue;
      matches.push({ row, position });
      if (matches.length > limit) break;
    }
    if (rows.length < BATCH || fresh === 0) exhausted = true;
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
};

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
  return { issue, lease, description, branchName };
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
