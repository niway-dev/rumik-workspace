// The pure rules of the workspace Home: what counts as Today, Unassigned, Updated and Inbox, the
// order of each list and which running sprint is the primary one. The caller passes the clock,
// zone, member and team facts through `HomeRuleContext`, so web and desktop agree on every row.
import { civilDateInZone } from "./days";
import type { StatusCategory } from "./filters";

export type HomeRuleActor = { kind: string; id: string };

/** What the Home rules need to know about an issue; a stored row satisfies it. */
export type HomeRuleIssue = {
  id: string;
  teamId: string;
  statusId: string;
  priority: number;
  assigneeMemberId?: string | null;
  dueDate?: string | null;
  createdAt?: number;
  takenAt?: number | null;
  updatedAt?: number;
  updatedBy?: HomeRuleActor | null;
  sprintId?: string | null;
  archivedAt?: number | null;
};

export type HomeRuleContext = {
  /** The viewer's member id. */
  memberId: string;
  /** Today's civil date in the viewer's zone. */
  today: string;
  /** The viewer's zone (prefs, then workspace, then UTC), used to read `takenAt`. */
  zone: string;
  /** The teams the viewer is in. */
  teamIds: ReadonlySet<string> | readonly string[];
  /** statusId -> category. */
  statusCategoryById:
    | ReadonlyMap<string, StatusCategory>
    | Readonly<Record<string, StatusCategory>>;
  /** Open sprints active today in their own team's zone. */
  runningSprintIds: ReadonlySet<string> | readonly string[];
};

type Tokens = ReadonlySet<string> | readonly string[];

function includes(tokens: Tokens, value: string): boolean {
  return Array.isArray(tokens)
    ? tokens.includes(value)
    : (tokens as ReadonlySet<string>).has(value);
}

function categoryOf(ctx: HomeRuleContext, statusId: string): StatusCategory | undefined {
  const source = ctx.statusCategoryById;
  if (source instanceof Map) return source.get(statusId);
  return Object.prototype.hasOwnProperty.call(source, statusId)
    ? (source as Readonly<Record<string, StatusCategory>>)[statusId]
    : undefined;
}

function isOpenIssue(issue: HomeRuleIssue, ctx: HomeRuleContext): boolean {
  if (issue.archivedAt != null) return false;
  const category = categoryOf(ctx, issue.statusId);
  return category !== "completed" && category !== "canceled";
}

// Urgent (1) first, no priority (0) last.
const priorityRank = (priority: number): number => (priority === 0 ? 5 : priority);

// Civil dates first, undated last, then priority (none last), then id.
export function compareTodayOrder(a: HomeRuleIssue, b: HomeRuleIssue): number {
  const dueA = a.dueDate ?? null;
  const dueB = b.dueDate ?? null;
  if (dueA !== dueB) {
    if (dueA === null) return 1;
    if (dueB === null) return -1;
    if (dueA < dueB) return -1;
    if (dueA > dueB) return 1;
  }
  const pa = priorityRank(a.priority);
  const pb = priorityRank(b.priority);
  if (pa !== pb) return pa - pb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Today: open, assigned to me, and in my team's running sprint, due today or earlier, or taken today. */
export function isTodayIssue(issue: HomeRuleIssue, ctx: HomeRuleContext): boolean {
  if (!isOpenIssue(issue, ctx)) return false;
  if (issue.assigneeMemberId !== ctx.memberId) return false;
  if (issue.sprintId != null && includes(ctx.runningSprintIds, issue.sprintId)) return true;
  if (issue.dueDate != null && issue.dueDate <= ctx.today) return true;
  return (
    typeof issue.takenAt === "number" && civilDateInZone(issue.takenAt, ctx.zone) === ctx.today
  );
}

/** The Today rows in their order: due date (undated last), priority (none last), id. */
export function selectToday<T extends HomeRuleIssue>(
  issues: readonly T[],
  ctx: HomeRuleContext,
): T[] {
  return issues.filter((issue) => isTodayIssue(issue, ctx)).sort(compareTodayOrder);
}

/** Unassigned: an issue of my teams with no assignee and the `unstarted` category. */
export function isUnassignedIssue(issue: HomeRuleIssue, ctx: HomeRuleContext): boolean {
  return (
    issue.archivedAt == null &&
    includes(ctx.teamIds, issue.teamId) &&
    issue.assigneeMemberId == null &&
    categoryOf(ctx, issue.statusId) === "unstarted"
  );
}

export function compareUnassignedOrder(a: HomeRuleIssue, b: HomeRuleIssue): number {
  const pa = priorityRank(a.priority);
  const pb = priorityRank(b.priority);
  if (pa !== pb) return pa - pb;
  const ca = a.createdAt ?? 0;
  const cb = b.createdAt ?? 0;
  if (ca !== cb) return ca - cb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Updated: a live issue of my teams whose `updatedBy` is not me. An agent acting for me counts as
 * not me, and a row without `updatedBy` is kept. Newest first.
 */
export function isUpdatedIssue(issue: HomeRuleIssue, ctx: HomeRuleContext): boolean {
  if (issue.archivedAt != null) return false;
  if (!includes(ctx.teamIds, issue.teamId)) return false;
  const actor = issue.updatedBy;
  if (actor == null) return true;
  return !(actor.kind === "member" && actor.id === ctx.memberId);
}

export function compareUpdatedOrder(a: HomeRuleIssue, b: HomeRuleIssue): number {
  const diff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Keeps the first `limit` rows under `compare` while reading every candidate once. */
function topRows<T>(rows: readonly T[], compare: (a: T, b: T) => number, limit: number): T[] {
  if (limit <= 0) return [];
  const kept: T[] = [];
  for (const row of rows) {
    if (kept.length === limit && compare(row, kept[limit - 1]!) >= 0) continue;
    let at = kept.length;
    while (at > 0 && compare(row, kept[at - 1]!) < 0) at -= 1;
    kept.splice(at, 0, row);
    if (kept.length > limit) kept.pop();
  }
  return kept;
}

/** The first `limit` Unassigned rows and the real total, without sorting the whole input. */
export function selectUnassigned<T extends HomeRuleIssue>(
  issues: readonly T[],
  ctx: HomeRuleContext,
  limit = 12,
): { items: T[]; total: number } {
  const matching = issues.filter((issue) => isUnassignedIssue(issue, ctx));
  return { items: topRows(matching, compareUnassignedOrder, limit), total: matching.length };
}

/** The first `limit` Updated rows and the real total, without sorting the whole input. */
export function selectUpdated<T extends HomeRuleIssue>(
  issues: readonly T[],
  ctx: HomeRuleContext,
  limit = 12,
): { items: T[]; total: number } {
  const matching = issues.filter((issue) => isUpdatedIssue(issue, ctx));
  return { items: topRows(matching, compareUpdatedOrder, limit), total: matching.length };
}

export type InboxOrderable = {
  id: string;
  createdAt: number;
  readAt?: number | null;
  archivedAt?: number | null;
};

/** Inbox: unread first, then newest; the id breaks a tie. */
export function compareInboxOrder(a: InboxOrderable, b: InboxOrderable): number {
  const unreadA = a.readAt == null ? 0 : 1;
  const unreadB = b.readAt == null ? 0 : 1;
  if (unreadA !== unreadB) return unreadA - unreadB;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function orderInbox<T extends InboxOrderable>(items: readonly T[]): T[] {
  return [...items].sort(compareInboxOrder);
}

export type PrimarySprintCandidate = { id: string; teamId: string; endsOn: string };

/**
 * The primary running sprint: the team with the most of my Today issues, then the soonest
 * `endsOn`, then the sprint id. `null` when no sprint is running.
 */
export function pickPrimarySprint<T extends PrimarySprintCandidate>(
  running: readonly T[],
  todayIssues: readonly { teamId: string }[],
): T | null {
  if (running.length === 0) return null;
  const counts = new Map<string, number>();
  for (const issue of todayIssues) {
    counts.set(issue.teamId, (counts.get(issue.teamId) ?? 0) + 1);
  }
  let best: T | null = null;
  let bestCount = -1;
  for (const sprint of running) {
    const count = counts.get(sprint.teamId) ?? 0;
    const better =
      best === null ||
      count > bestCount ||
      (count === bestCount &&
        (sprint.endsOn < best.endsOn || (sprint.endsOn === best.endsOn && sprint.id < best.id)));
    if (better) {
      best = sprint;
      bestCount = count;
    }
  }
  return best;
}
