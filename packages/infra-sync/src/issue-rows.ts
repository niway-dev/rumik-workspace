import type { LocalRow } from "@rumik/domain/repositories";
import { generateKeyBetween } from "fractional-indexing";

/** `createIssue`'s arguments without `operationId` (`engine.write` adds it). */
export type CreateIssueInput = {
  issueId: string;
  teamId: string;
  title: string;
  statusId?: string;
  priority?: number;
  labelIds?: string[];
  assigneeMemberId?: string;
  projectId?: string;
  sprintId?: string;
  parentIssueId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  sortKey?: string;
  /** Other documents linked to the issue, in order; at most 20. */
  docIds?: string[];
  /**
   * The description as ProseMirror JSON text. It rides the outbox item to the server, which writes
   * the body with the issue; the optimistic row has no body.
   */
  descriptionJson?: string;
};

/** What a status row says about completion: the `category` of a local status, `undefined` if unknown. */
export type CategoryOf = (statusId: string) => string | undefined;

export type CreateIssueContext = {
  now: number;
  /** The caller's member id (`getWorkspace().me.memberId`). */
  memberId: string;
  /** The greatest `sortKey` among the team's non-archived local issues, `null` when none. */
  lastSortKey: string | null;
  /** The team row's `defaultStatusId`, used when the input names no status. */
  defaultStatusId: string | null;
  categoryOf: CategoryOf;
};

/** The completion stamps a status category implies, as the server sets them (`completionFor`). */
function completionFor(
  category: string | undefined,
  now: number,
  previous: { completedAt?: unknown; canceledAt?: unknown },
): { completedAt?: number; canceledAt?: number } {
  if (category === "completed") {
    return { completedAt: typeof previous.completedAt === "number" ? previous.completedAt : now };
  }
  if (category === "canceled") {
    return { canceledAt: typeof previous.canceledAt === "number" ? previous.canceledAt : now };
  }
  return {};
}

/** The greatest `sortKey` among a team's non-archived issues, `null` when there are none. */
export function lastSortKey(rows: LocalRow[]): string | null {
  let last: string | null = null;
  for (const row of rows) {
    const key = row.data.sortKey;
    if (typeof key === "string" && (last === null || key > last)) last = key;
  }
  return last;
}

/**
 * The optimistic row of a `createIssue` that has not reached the server: no `number` (the screens
 * show "Not synced yet"), `rev` 0 so the server's `rev` 1 replaces it, and the sort key the caller also
 * sends, so the server keeps the position the user saw.
 */
export function buildCreateIssueRow(input: CreateIssueInput, ctx: CreateIssueContext): LocalRow {
  const statusId = input.statusId ?? ctx.defaultStatusId ?? "";
  const sortKey = input.sortKey ?? generateKeyBetween(ctx.lastSortKey, null);
  const data: Record<string, unknown> = {
    id: input.issueId,
    scopeKey: `team:${input.teamId}`,
    rev: 0,
    number: null,
    teamId: input.teamId,
    title: input.title.trim(),
    statusId,
    priority: input.priority ?? 0,
    labelIds: input.labelIds ?? [],
    sortKey,
    createdBy: { kind: "member", id: ctx.memberId },
    updatedBy: { kind: "member", id: ctx.memberId },
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  const optional = {
    assigneeMemberId: input.assigneeMemberId,
    projectId: input.projectId,
    sprintId: input.sprintId,
    parentIssueId: input.parentIssueId,
    estimate: input.estimate,
    startDate: input.startDate,
    dueDate: input.dueDate,
    docIds: input.docIds !== undefined && input.docIds.length > 0 ? input.docIds : undefined,
  };
  for (const [key, value] of Object.entries(optional)) if (value !== undefined) data[key] = value;
  Object.assign(data, completionFor(ctx.categoryOf(statusId), ctx.now, {}));
  return {
    table: "issues",
    id: input.issueId,
    scopeKey: `team:${input.teamId}`,
    rev: 0,
    data,
  };
}

/**
 * `existing` with `patch` merged into `data`: a `null` value deletes the key, any other value
 * overwrites it. `rev` is unchanged (the server's operation brings the next one). A `statusId`
 * re-derives `completedAt` and `canceledAt` from the status category when `categoryOf` knows it.
 */
export function buildUpdateIssueRow(
  existing: LocalRow,
  patch: Record<string, unknown>,
  now: number,
  categoryOf?: CategoryOf,
  memberId?: string,
): LocalRow {
  const data: Record<string, unknown> = { ...existing.data };
  for (const [key, value] of Object.entries(patch)) {
    // An absent key is not a change: the server drops `undefined` from a patch too.
    if (value === undefined) continue;
    if (value === null) delete data[key];
    else data[key] = key === "title" && typeof value === "string" ? value.trim() : value;
  }
  data.updatedAt = now;
  if (memberId !== undefined && memberId !== "") data.updatedBy = { kind: "member", id: memberId };
  if (patch.assigneeMemberId !== undefined) delete data.takenAt;
  if (typeof patch.statusId === "string" && categoryOf !== undefined) {
    // A status the client does not know keeps the stamps: the server will settle them.
    const category = categoryOf(patch.statusId);
    if (category !== undefined) {
      delete data.completedAt;
      delete data.canceledAt;
      Object.assign(data, completionFor(category, now, existing.data));
    }
  }
  return { ...existing, data };
}
