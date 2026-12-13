// The one evaluator of a saved view's filters. Pure: it reads no clock, zone or store; the caller
// passes everything through `EvalContext`, so web, desktop and agents agree on every row.
import { addDays, weekEndOf, weekStartOf } from "./days";
import type { IsoWeekday } from "./days";
import type { StatusCategory, ViewFiltersV1 } from "./filters";

export type EvalIssue = {
  id: string;
  teamId: string;
  statusId: string;
  priority: number;
  labelIds: readonly string[];
  assigneeMemberId?: string | null;
  projectId?: string | null;
  /** Civil date `YYYY-MM-DD`. */
  dueDate?: string | null;
  archivedAt?: number | null;
};

export type LeaseHolderSnapshot = { agentName: string; expiresAt: number; runUrl?: string };

export type EvalContext = {
  /** The viewer's member id, or null when the `user:` scope is not ready: `me` then matches nothing. */
  memberId: string | null;
  /** Today's civil date in the viewer's zone. */
  today: string;
  /** 1 Monday to 7 Sunday. */
  weekStartsOn: IsoWeekday;
  /** statusId -> category; a status that is missing here is unresolved. */
  statusCategoryById:
    | ReadonlyMap<string, StatusCategory>
    | Readonly<Record<string, StatusCategory>>;
  /** issueId -> lease holder snapshot, built from unexpired holders; empty before the agents server. */
  leasesByIssue: ReadonlyMap<string, LeaseHolderSnapshot>;
  /** Epoch ms; a lease counts as active only while expiresAt > nowMs. */
  nowMs: number;
};

function categoryOf(ctx: EvalContext, statusId: string): StatusCategory | undefined {
  const source = ctx.statusCategoryById;
  if (source instanceof Map) return source.get(statusId);
  const record = source as Readonly<Record<string, StatusCategory>>;
  // Own keys only: a status id such as "constructor" must not resolve through the prototype.
  return Object.prototype.hasOwnProperty.call(record, statusId) ? record[statusId] : undefined;
}

function hasActiveLease(issue: EvalIssue, ctx: EvalContext): boolean {
  const lease = ctx.leasesByIssue.get(issue.id);
  return lease !== undefined && lease.expiresAt > ctx.nowMs;
}

function matchesAssignee(tokens: readonly string[], issue: EvalIssue, ctx: EvalContext): boolean {
  const assignee = issue.assigneeMemberId ?? null;
  return tokens.some((token) => {
    if (token === "me") return ctx.memberId !== null && assignee === ctx.memberId;
    if (token === "none") return assignee === null;
    return assignee === token;
  });
}

function matchesProject(tokens: readonly string[], issue: EvalIssue): boolean {
  const project = issue.projectId ?? null;
  return tokens.some((token) => (token === "none" ? project === null : project === token));
}

function matchesDue(
  tokens: readonly ViewFiltersDue[],
  issue: EvalIssue,
  ctx: EvalContext,
): boolean {
  const due = issue.dueDate ?? null;
  return tokens.some((token) => {
    if (token === "none") return due === null;
    if (due === null) return false;
    switch (token) {
      case "overdue":
        return due < ctx.today;
      case "today":
        return due === ctx.today;
      case "tomorrow":
        return due === addDays(ctx.today, 1);
      case "thisWeek":
        return (
          due >= weekStartOf(ctx.today, ctx.weekStartsOn) &&
          due <= weekEndOf(ctx.today, ctx.weekStartsOn)
        );
    }
  });
}

type ViewFiltersDue = NonNullable<ViewFiltersV1["due"]>[number];

/**
 * Whether `issue` passes `filters`. Absent fields do not filter; fields combine with AND, entries
 * inside a field with OR; a present empty array matches nothing; an archived issue never matches.
 */
export function matchesFilters(
  filters: ViewFiltersV1,
  issue: EvalIssue,
  ctx: EvalContext,
): boolean {
  if (issue.archivedAt !== undefined && issue.archivedAt !== null) return false;

  if (filters.teams && !filters.teams.includes(issue.teamId)) return false;

  if (filters.statusCategory) {
    const category = categoryOf(ctx, issue.statusId);
    if (category === undefined || !filters.statusCategory.includes(category)) return false;
  }

  if (filters.statusIds && !filters.statusIds.includes(issue.statusId)) return false;
  if (filters.assignee && !matchesAssignee(filters.assignee, issue, ctx)) return false;
  if (filters.priority && !filters.priority.includes(issue.priority)) return false;

  if (filters.labels) {
    const wanted = filters.labels;
    if (!issue.labelIds.some((labelId) => wanted.includes(labelId))) return false;
  }

  if (filters.project && !matchesProject(filters.project, issue)) return false;
  if (filters.due && !matchesDue(filters.due, issue, ctx)) return false;

  if (filters.lease) {
    const active = hasActiveLease(issue, ctx);
    const matches = filters.lease.some((token) => (token === "active" ? active : !active));
    if (!matches) return false;
  }

  return true;
}

/** The rows that pass `filters`, in input order. The input is not mutated. */
export function evaluateView<T extends EvalIssue>(
  filters: ViewFiltersV1,
  rows: readonly T[],
  ctx: EvalContext,
): T[] {
  return rows.filter((row) => matchesFilters(filters, row, ctx));
}
