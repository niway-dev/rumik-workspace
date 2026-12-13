// The day groups of the Today and This week views, and the lease helpers they share. Pure: the
// caller passes the clock and the zone through `EvalContext`, so web and desktop group the same.
import { addDays, weekEndOf } from "./days";
import { evaluateView } from "./evaluate";
import type { EvalContext, EvalIssue, LeaseHolderSnapshot } from "./evaluate";
import type { StatusCategory } from "./filters";
import { thisWeekBasePreset, todayBasePreset } from "./presets";

export type DayGroupKind = "overdue" | "today" | "tomorrow" | "day" | "in-progress";

/**
 * One group of a day view. `id` is stable: `overdue`, `today`, `tomorrow`, `in-progress`, or the
 * civil date of a `day` group. A group can be empty; the screen decides whether to draw it.
 */
export type DayGroup<T extends EvalIssue> = {
  id: string;
  kind: DayGroupKind;
  /** The civil date of a `day` group. */
  date?: string;
  items: T[];
};

const IN_PROGRESS: readonly StatusCategory[] = ["started", "review"];

// Urgent (1) first, no priority (0) last.
const priorityRank = (priority: number): number => (priority === 0 ? 5 : priority);

type Categorizer = (issue: EvalIssue) => StatusCategory | undefined;

function categorizer(ctx: EvalContext): Categorizer {
  const source = ctx.statusCategoryById;
  return (issue) =>
    source instanceof Map
      ? source.get(issue.statusId)
      : Object.prototype.hasOwnProperty.call(source, issue.statusId)
        ? (source as Readonly<Record<string, StatusCategory>>)[issue.statusId]
        : undefined;
}

const isInProgress = (issue: EvalIssue, categoryOf: Categorizer): boolean => {
  const category = categoryOf(issue);
  return category !== undefined && IN_PROGRESS.includes(category);
};

// A stable sort: ties keep the input (replica) order.
function byUrgency<T extends EvalIssue>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) => priorityRank(a.item.priority) - priorityRank(b.item.priority) || a.index - b.index,
    )
    .map(({ item }) => item);
}

function byDueThenUrgency<T extends EvalIssue>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        (a.item.dueDate ?? "").localeCompare(b.item.dueDate ?? "") ||
        priorityRank(a.item.priority) - priorityRank(b.item.priority) ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

/**
 * Today and tomorrow (decision 5): Overdue (due before today), Today (due today, or started or in
 * review), Tomorrow (due tomorrow). Each issue is in the first group it fits; the rest are hidden.
 */
export function groupToday<T extends EvalIssue>(
  issues: readonly T[],
  ctx: EvalContext,
): DayGroup<T>[] {
  const mine = evaluateView(todayBasePreset().filters, issues, ctx);
  const categoryOf = categorizer(ctx);
  const tomorrow = addDays(ctx.today, 1);
  const overdue: T[] = [];
  const today: T[] = [];
  const next: T[] = [];
  for (const issue of mine) {
    const due = issue.dueDate ?? null;
    if (due !== null && due < ctx.today) overdue.push(issue);
    else if (due === ctx.today || isInProgress(issue, categoryOf)) today.push(issue);
    else if (due === tomorrow) next.push(issue);
  }
  return [
    { id: "overdue", kind: "overdue", items: byDueThenUrgency(overdue) },
    { id: "today", kind: "today", items: byUrgency(today) },
    { id: "tomorrow", kind: "tomorrow", items: byUrgency(next) },
  ];
}

/**
 * This week (decision 8): Overdue, one group per day from today to the week's last day by `dueDate`,
 * then started work with no date this week. Past days of the week are not drawn.
 */
export function groupThisWeek<T extends EvalIssue>(
  issues: readonly T[],
  ctx: EvalContext,
): DayGroup<T>[] {
  const mine = evaluateView(thisWeekBasePreset().filters, issues, ctx);
  const categoryOf = categorizer(ctx);
  const last = weekEndOf(ctx.today, ctx.weekStartsOn);
  const days: DayGroup<T>[] = [];
  for (let date = ctx.today; date <= last; date = addDays(date, 1)) {
    days.push({ id: date, kind: "day", date, items: [] });
  }
  const overdue: T[] = [];
  const inProgress: T[] = [];
  for (const issue of mine) {
    const due = issue.dueDate ?? null;
    if (due !== null && due < ctx.today) {
      overdue.push(issue);
    } else if (due !== null && due <= last) {
      days.find((group) => group.date === due)?.items.push(issue);
    } else if (isInProgress(issue, categoryOf)) {
      inProgress.push(issue);
    }
  }
  return [
    { id: "overdue", kind: "overdue", items: byDueThenUrgency(overdue) },
    ...days.map((group) => ({ ...group, items: byUrgency(group.items) })),
    { id: "in-progress", kind: "in-progress", items: byUrgency(inProgress) },
  ];
}

/** Whole minutes a lease has left, rounded up so "1m" shows until it expires; `null` once expired. */
export function leaseMinutesLeft(expiresAt: number, nowMs: number): number | null {
  return expiresAt > nowMs ? Math.ceil((expiresAt - nowMs) / 60_000) : null;
}

type LeaseRowLike = { issueId?: unknown; holder?: unknown };

/**
 * The lease map for `EvalContext` from `issueLeases` rows (their `data`): only rows whose holder
 * names an agent and has not expired. An empty list, as before the agents server, gives an empty map.
 */
export function leasesFromRows(
  rows: readonly LeaseRowLike[],
  nowMs: number,
): Map<string, LeaseHolderSnapshot> {
  const map = new Map<string, LeaseHolderSnapshot>();
  for (const row of rows) {
    const holder = row.holder;
    if (typeof row.issueId !== "string" || typeof holder !== "object" || holder === null) continue;
    const { agentName, expiresAt, runUrl } = holder as Record<string, unknown>;
    if (typeof agentName !== "string" || typeof expiresAt !== "number" || expiresAt <= nowMs) {
      continue;
    }
    map.set(row.issueId, {
      agentName,
      expiresAt,
      ...(typeof runUrl === "string" ? { runUrl } : {}),
    });
  }
  return map;
}
