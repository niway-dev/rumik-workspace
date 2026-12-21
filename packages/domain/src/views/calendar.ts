// The month calendar's pure logic: the grid of days, where an issue lands, and the date patch a
// drop writes. Everything works on civil dates (`YYYY-MM-DD`), so no zone is involved here; only
// the screen's "today" highlight reads the viewer's zone.

import { addDays, daysBetween, weekStartOf, type IsoWeekday } from "./days";

/** Six weeks always: a month never needs more, and the grid keeps one height. */
export const CALENDAR_WEEKS = 6;

export type CalendarDay = {
  /** `YYYY-MM-DD`. */
  date: string;
  /** The day belongs to the month on screen (the rest are the neighbouring months' days). */
  inMonth: boolean;
};

/** The first day of the month that contains `civil`, as `YYYY-MM-01`. */
export function monthStartOf(civil: string): string {
  return `${civil.slice(0, 7)}-01`;
}

/** The first day of the month `n` months after (or, negative, before) `monthStart`. */
export function shiftMonth(monthStart: string, n: number): string {
  const year = Number(monthStart.slice(0, 4));
  const month = Number(monthStart.slice(5, 7)) - 1 + n;
  const shiftedYear = year + Math.floor(month / 12);
  const shiftedMonth = ((month % 12) + 12) % 12;
  return `${String(shiftedYear).padStart(4, "0")}-${String(shiftedMonth + 1).padStart(2, "0")}-01`;
}

/** Six weeks starting on the week start on or before the first of the month, as rows of seven. */
export function monthGrid(monthStart: string, weekStartsOn: IsoWeekday = 1): CalendarDay[][] {
  const first = monthStartOf(monthStart);
  const month = first.slice(0, 7);
  const gridStart = weekStartOf(first, weekStartsOn);
  return Array.from({ length: CALENDAR_WEEKS }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => {
      const date = addDays(gridStart, week * 7 + day);
      return { date, inMonth: date.startsWith(month) };
    }),
  );
}

export type CalendarIssue = {
  id: string;
  dueDate: string | null;
  priority: number;
  sortKey: string;
};

// Urgent (1) first, then High, Medium and Low; no priority (0) last.
const priorityRank = (priority: number) => (priority >= 1 && priority <= 4 ? priority : 5);

const byPriorityThenSortKey = (a: CalendarIssue, b: CalendarIssue) =>
  priorityRank(a.priority) - priorityRank(b.priority) ||
  (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The issues of each day, by priority and then `sortKey`, and the ones without a due date (the
 * tray) in the same order. A day outside the month on screen still gets its issues: the caller
 * picks which days to draw.
 */
export function placeOnCalendar<T extends CalendarIssue>(
  issues: readonly T[],
): { byDay: Map<string, T[]>; unscheduled: T[] } {
  const byDay = new Map<string, T[]>();
  const unscheduled: T[] = [];
  for (const issue of [...issues].sort(byPriorityThenSortKey)) {
    if (issue.dueDate === null) {
      unscheduled.push(issue);
      continue;
    }
    const list = byDay.get(issue.dueDate);
    if (list === undefined) byDay.set(issue.dueDate, [issue]);
    else list.push(issue);
  }
  return { byDay, unscheduled };
}

export type CalendarSprintState = "upcoming" | "active" | "ended" | "closing" | "closed";

/** The calendar's view of a sprint: enough to place its band and paint its state. */
export type CalendarSprint = {
  id: string;
  label: string;
  /** `YYYY-MM-DD`, inclusive. */
  startsOn: string;
  endsOn: string;
  state: CalendarSprintState;
};

/** One sprint's band clipped to a single week's seven columns. */
export type SprintBandSegment = {
  sprint: CalendarSprint;
  /** Column of the first visible day, 0..6. */
  startCol: number;
  /** Number of columns covered, 1..7. */
  spanCols: number;
  /** The sprint starts inside this week (not before its first day). */
  startsInWeek: boolean;
  /** The sprint ends inside this week (not after its last day). */
  endsInWeek: boolean;
};

/**
 * The sprint bands visible in one week, clipped to its date range. A sprint that starts before the
 * week begins at column 0 with `startsInWeek: false`; one that ends after the week stops at its last
 * column with `endsInWeek: false`. Sprints outside the week are omitted. Ordered left to right.
 */
export function placeSprintBands(
  weekDays: readonly CalendarDay[],
  sprints: readonly CalendarSprint[],
): SprintBandSegment[] {
  if (weekDays.length === 0) return [];
  const weekStart = weekDays[0]!.date;
  const weekEnd = weekDays[weekDays.length - 1]!.date;
  const lastCol = weekDays.length - 1;
  const segments: SprintBandSegment[] = [];
  for (const sprint of sprints) {
    if (sprint.endsOn < weekStart || sprint.startsOn > weekEnd) continue;
    const clippedStart = sprint.startsOn < weekStart ? weekStart : sprint.startsOn;
    const clippedEnd = sprint.endsOn > weekEnd ? weekEnd : sprint.endsOn;
    const startCol = Math.min(Math.max(daysBetween(weekStart, clippedStart), 0), lastCol);
    const endCol = Math.min(Math.max(daysBetween(weekStart, clippedEnd), 0), lastCol);
    if (endCol < startCol) continue;
    segments.push({
      sprint,
      startCol,
      spanCols: endCol - startCol + 1,
      startsInWeek: sprint.startsOn >= weekStart && sprint.startsOn <= weekEnd,
      endsInWeek: sprint.endsOn >= weekStart && sprint.endsOn <= weekEnd,
    });
  }
  return segments.sort(
    (a, b) =>
      a.startCol - b.startCol ||
      a.sprint.startsOn.localeCompare(b.sprint.startsOn) ||
      a.sprint.id.localeCompare(b.sprint.id),
  );
}

export type CalendarDatePatch = { dueDate: string; startDate?: string };

/**
 * The one patch a drop writes. The server rejects a start after the due date, so a due date moved
 * before `startDate` carries `startDate` along: a card dragged from a day keeps its span (the start
 * moves back by the same number of days), and a card dropped from the tray, which had no due date to
 * measure from, gets `startDate` equal to the day it lands on.
 */
export function calendarDropPatch(
  issue: { dueDate: string | null; startDate: string | null },
  targetDay: string,
): CalendarDatePatch {
  const { dueDate, startDate } = issue;
  if (startDate === null || startDate <= targetDay) return { dueDate: targetDay };
  if (dueDate === null) return { dueDate: targetDay, startDate: targetDay };
  const shifted = addDays(startDate, daysBetween(dueDate, targetDay));
  // An already out-of-order pair cannot be measured as a span; the day itself is the safe start.
  return { dueDate: targetDay, startDate: shifted <= targetDay ? shifted : targetDay };
}
