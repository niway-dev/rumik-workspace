import { addDays, civilDateInZone, daysBetween, isCivilDate, resolveTimeZone } from "../views/days";

/** The longest a sprint may last, inclusive of both ends. */
export const MAX_SPRINT_DAYS = 366;

/** The longest a sprint's optional name may be. */
export const MAX_SPRINT_NAME_LENGTH = 80;

/** What the rules need to know about a sprint; a stored row satisfies it. */
export type SprintLike = {
  id: string;
  startsOn: string;
  endsOn: string;
  closingAt?: number | null;
  closedAt?: number | null;
  archivedAt?: number | null;
};

/**
 * `ended` is a sprint whose end date has passed but which is not closed yet: the scheduled job
 * closes it within the hour.
 */
export type SprintState = "upcoming" | "active" | "ended" | "closing" | "closed";

/** `today` is the team's civil date (`teamToday`). */
export function sprintState(sprint: SprintLike, today: string): SprintState {
  if (sprint.closedAt != null) return "closed";
  if (sprint.closingAt != null) return "closing";
  if (today < sprint.startsOn) return "upcoming";
  if (today > sprint.endsOn) return "ended";
  return "active";
}

/** An open sprint takes issues: not closed, not closing, not archived. */
export function isOpenSprint(sprint: SprintLike): boolean {
  return sprint.closedAt == null && sprint.closingAt == null && sprint.archivedAt == null;
}

/**
 * The zone a team's sprints end in: the team's own, then the workspace's, then `UTC`. A name this
 * runtime rejects is skipped, so a stale value never throws.
 */
export function resolveTeamZone(
  teamTimeZone: string | null | undefined,
  workspaceTimeZone: string | null | undefined,
): string {
  return resolveTimeZone([teamTimeZone, workspaceTimeZone]);
}

/** The team's civil date at `nowMs`. Computed on every call: a DST or zone change is never cached. */
export function teamToday(nowMs: number, timeZone: string): string {
  return civilDateInZone(nowMs, timeZone);
}

/** A sprint is due when the team's date is after its last day, that is, at `endsOn` `24:00`. */
export function isSprintDue(sprint: SprintLike, today: string): boolean {
  return sprint.closedAt == null && today > sprint.endsOn;
}

/** Inclusive date ranges: two sprints that share a day overlap. */
export function sprintsOverlap(
  a: Pick<SprintLike, "startsOn" | "endsOn">,
  b: Pick<SprintLike, "startsOn" | "endsOn">,
): boolean {
  return a.startsOn <= b.endsOn && b.startsOn <= a.endsOn;
}

export type SprintDateProblem =
  | "invalid-date"
  | "end-before-start"
  | "too-long"
  | { overlaps: string };

/**
 * `null` when the dates are fine. `others` are the team's other sprints; archived ones are
 * ignored, closed ones count.
 */
export function validateSprintDates(
  dates: { startsOn: string; endsOn: string },
  others: readonly SprintLike[],
): SprintDateProblem | null {
  if (!isCivilDate(dates.startsOn) || !isCivilDate(dates.endsOn)) return "invalid-date";
  if (dates.endsOn < dates.startsOn) return "end-before-start";
  if (daysBetween(dates.startsOn, dates.endsOn) + 1 > MAX_SPRINT_DAYS) return "too-long";
  for (const other of others) {
    if (other.archivedAt != null) continue;
    if (sprintsOverlap(dates, other)) return { overlaps: other.id };
  }
  return null;
}

/**
 * The sprint issues roll over to: the open sprint with the earliest start after `sprint` ends.
 * Sprints never overlap, so "after" is unambiguous.
 */
export function nextSprint<T extends SprintLike>(
  sprints: readonly T[],
  sprint: Pick<SprintLike, "id" | "endsOn">,
): T | null {
  let best: T | null = null;
  for (const candidate of sprints) {
    if (candidate.id === sprint.id || !isOpenSprint(candidate)) continue;
    if (candidate.startsOn <= sprint.endsOn) continue;
    if (best === null || candidate.startsOn < best.startsOn) best = candidate;
  }
  return best;
}

/** The first day of the sprint that follows a sprint that ends on `endsOn`. */
export function dayAfter(endsOn: string): string {
  return addDays(endsOn, 1);
}

/**
 * The last day a sprint keeps when it is closed by hand on `today` (the team's civil date): the
 * day before, but never before its first day. Dates are inclusive and closed sprints still count
 * for overlap, so a sprint that ended today would block the next one from starting today. A sprint
 * whose last day has already passed keeps its dates.
 */
export function endsOnWhenClosedEarly(
  sprint: Pick<SprintLike, "startsOn" | "endsOn">,
  today: string,
): string {
  if (today > sprint.endsOn) return sprint.endsOn;
  const yesterday = addDays(today, -1);
  return yesterday > sprint.startsOn ? yesterday : sprint.startsOn;
}

/**
 * The day the sprint after a closed one can start now: the first day the closed sprint does not
 * hold, never before `today` (the team's civil date). A sprint closed by hand ends the day before
 * today, so that is today; one that started and was closed today ends today, so that is tomorrow.
 * `null` when starting now would not move the next sprint earlier or would put its first day past
 * its last day, so the action is not offered.
 */
export function startNextSprintOn(
  closed: Pick<SprintLike, "endsOn">,
  next: Pick<SprintLike, "startsOn" | "endsOn">,
  today: string,
): string | null {
  const free = dayAfter(closed.endsOn);
  const day = free > today ? free : today;
  return day < next.startsOn && day <= next.endsOn ? day : null;
}

/** The length a new sprint starts with, in days: two weeks. */
export const DEFAULT_SPRINT_DAYS = 14;

/**
 * The dates the create form starts with: the day after the last live sprint ends (so it cannot
 * overlap), or `today` when no sprint ends today or later, lasting two weeks.
 */
export function defaultSprintDates(
  sprints: readonly Pick<SprintLike, "endsOn" | "closedAt" | "archivedAt">[],
  today: string,
): { startsOn: string; endsOn: string } {
  let latestEnd: string | null = null;
  for (const sprint of sprints) {
    if (sprint.archivedAt != null) continue;
    if (latestEnd === null || sprint.endsOn > latestEnd) latestEnd = sprint.endsOn;
  }
  const startsOn = latestEnd !== null && latestEnd >= today ? dayAfter(latestEnd) : today;
  return { startsOn, endsOn: addDays(startsOn, DEFAULT_SPRINT_DAYS - 1) };
}

/** `Sprint 12`, or `Sprint 12: Hardening` when the sprint has a name. */
export function sprintLabel(sprint: { number: number; name?: string | null }): string {
  const name = sprint.name?.trim();
  return name ? `Sprint ${sprint.number}: ${name}` : `Sprint ${sprint.number}`;
}

/** The statuses whose issues a rollover leaves where they are. */
export function isFinishedCategory(category: string | undefined): boolean {
  return category === "completed" || category === "canceled";
}
