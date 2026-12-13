// Day math on civil dates (`YYYY-MM-DD` strings). A civil date has no zone: comparing two of them
// is a plain string comparison, and day arithmetic runs on UTC calendar math so DST never shifts it.
// Only `civilDateInZone` knows about zones, and it reads `Intl` parts, never a formatted string.

export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const CIVIL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** True when `name` is a time zone this runtime knows. */
export function isValidTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The first valid candidate, or `"UTC"` when none is valid. */
export function resolveTimeZone(candidates: readonly (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    if (candidate && isValidTimeZone(candidate)) return candidate;
  }
  return "UTC";
}

const formatterByZone = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterByZone.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatterByZone.set(timeZone, formatter);
  }
  return formatter;
}

/** The civil date of the instant `nowMs` as seen in `timeZone`. Throws a RangeError for an invalid zone. */
export function civilDateInZone(nowMs: number, timeZone: string): string {
  const parts = formatterFor(timeZone).formatToParts(nowMs);
  const part = (type: "year" | "month" | "day"): string => {
    const found = parts.find((candidate) => candidate.type === type);
    if (!found) throw new RangeError(`Missing ${type} part for time zone ${timeZone}`);
    return found.value;
  };
  return formatCivil(Number(part("year")), Number(part("month")), Number(part("day")));
}

function formatCivil(year: number, month: number, day: number): string {
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

// A UTC instant for a civil date. `setUTCFullYear` avoids `Date.UTC` mapping years 0 to 99 to 19xx.
function toUtcMs(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

function parseCivil(civil: string): { year: number; month: number; day: number } {
  const match = CIVIL_DATE_PATTERN.exec(civil);
  if (!match) throw new RangeError(`Not a civil date: ${civil}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(toUtcMs(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new RangeError(`Not a civil date: ${civil}`);
  }
  return { year, month, day };
}

/** True for a `YYYY-MM-DD` string that is a real calendar date. */
export function isCivilDate(value: string): boolean {
  try {
    parseCivil(value);
    return true;
  } catch {
    return false;
  }
}

/** `civil` plus `n` days (negative goes back). Calendar math, so DST never shifts it. */
export function addDays(civil: string, n: number): string {
  const { year, month, day } = parseCivil(civil);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + n);
  return formatCivil(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** ISO weekday: Monday is 1, Sunday is 7. */
export function isoWeekday(civil: string): IsoWeekday {
  const { year, month, day } = parseCivil(civil);
  const dayOfWeek = new Date(toUtcMs(year, month, day)).getUTCDay();
  return (dayOfWeek === 0 ? 7 : dayOfWeek) as IsoWeekday;
}

/** The latest date on or before `civil` whose weekday is `weekStartsOn`. */
export function weekStartOf(civil: string, weekStartsOn: IsoWeekday = 1): string {
  const back = (isoWeekday(civil) - weekStartsOn + 7) % 7;
  return addDays(civil, -back);
}

/** The last day of the week that contains `civil` (start plus 6 days). */
export function weekEndOf(civil: string, weekStartsOn: IsoWeekday = 1): string {
  return addDays(weekStartOf(civil, weekStartsOn), 6);
}

/** `b` minus `a` in whole days. */
export function daysBetween(a: string, b: string): number {
  const from = parseCivil(a);
  const to = parseCivil(b);
  return Math.round(
    (toUtcMs(to.year, to.month, to.day) - toUtcMs(from.year, from.month, from.day)) / MS_PER_DAY,
  );
}
