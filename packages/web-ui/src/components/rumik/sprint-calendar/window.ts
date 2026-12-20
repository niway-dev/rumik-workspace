import { addDays, parseIsoDay, toIsoDay } from "../../../lib/date-iso";

/** How far before the earliest "today" the calendar starts, and past the latest it reaches. */
export const DAYS_BEFORE_TODAY = 14;
export const DAYS_AFTER_TODAY = 70;

export type CalendarWindow = {
  /** First and last day drawn, inclusive (`YYYY-MM-DD`). */
  from: string;
  to: string;
  /** Days drawn: `from` to `to` inclusive. */
  days: number;
};

type SprintSpan = { startsOn: string; endsOn: string; state: string };

const daysBetween = (from: string, to: string): number => {
  const a = parseIsoDay(from);
  const b = parseIsoDay(to);
  if (a === null || b === null) return 0;
  // Local midnights across a DST change differ by 23 or 25 hours: round to the nearest whole day.
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
};

const shift = (day: string, days: number): string => {
  const date = parseIsoDay(day);
  return date === null ? day : toIsoDay(addDays(date, days));
};

/**
 * The dates every lane shares: from two weeks before the earliest today to ten weeks after the
 * latest, widened to hold every open sprint whole. Closed sprints are history and never widen it
 * (they are clipped to it), so a team's years of old sprints do not stretch the page. `null` when
 * there is no lane to draw.
 */
export function calendarWindow(
  lanes: readonly { today: string; sprints: readonly SprintSpan[] }[],
): CalendarWindow | null {
  if (lanes.length === 0) return null;
  const todays = lanes.map((lane) => lane.today).sort();
  let from = shift(todays[0] ?? "", -DAYS_BEFORE_TODAY);
  let to = shift(todays[todays.length - 1] ?? "", DAYS_AFTER_TODAY);
  for (const lane of lanes) {
    for (const sprint of lane.sprints) {
      if (sprint.state === "closed") continue;
      if (sprint.startsOn < from) from = sprint.startsOn;
      if (sprint.endsOn > to) to = sprint.endsOn;
    }
  }
  return { from, to, days: daysBetween(from, to) + 1 };
}

/**
 * Where a sprint's bar sits in the window: the day it starts at (0 is `from`) and how many days it
 * spans, clipped to the window. `null` when it lies wholly outside.
 */
export function barSpan(
  window: CalendarWindow,
  sprint: Pick<SprintSpan, "startsOn" | "endsOn">,
): { start: number; length: number } | null {
  if (sprint.endsOn < window.from || sprint.startsOn > window.to) return null;
  const first = Math.max(daysBetween(window.from, sprint.startsOn), 0);
  const last = Math.min(daysBetween(window.from, sprint.endsOn), window.days - 1);
  return { start: first, length: last - first + 1 };
}

/** The offset of one day in the window, or `null` when it is outside it. */
export function dayOffset(window: CalendarWindow, day: string): number | null {
  if (day < window.from || day > window.to) return null;
  return daysBetween(window.from, day);
}

/** The first day of each week drawn, from the window's first day, for the header ticks. */
export function weekTicks(window: CalendarWindow): { offset: number; day: string }[] {
  const ticks: { offset: number; day: string }[] = [];
  for (let offset = 0; offset < window.days; offset += 7) {
    ticks.push({ offset, day: shift(window.from, offset) });
  }
  return ticks;
}
