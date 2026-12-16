/**
 * Calendar days as `YYYY-MM-DD` strings. The strings are what the data model stores (start and
 * due dates have no time and no zone), so these helpers build `Date`s from local year, month and
 * day, never from a UTC timestamp: `new Date("2026-12-20")` is midnight UTC and shows as the 19th
 * west of Greenwich.
 */

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The local-midnight `Date` of an ISO day, or `null` when the text is not a real day. */
export function parseIsoDay(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const match = ISO_DAY.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  // `new Date(2026, 1, 31)` rolls over to March; a real day survives the round trip.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/** The ISO day of a `Date`, by its local year, month and day. */
export function toIsoDay(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** A new `Date` that many calendar days away (negative goes back), at local midnight. */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** `0` is Sunday, as in `Date#getDay`. */
export type WeekDay = 0 | 1 | 2 | 3 | 4 | 5 | 6;

// Regions whose week starts on Sunday, for engines that cannot report it (WebKitGTK, older
// Firefox). Everywhere else the week starts on Monday.
const SUNDAY_REGIONS = new Set([
  "US",
  "CA",
  "MX",
  "BR",
  "JP",
  "IL",
  "KR",
  "PH",
  "TW",
  "HK",
  "SA",
  "AU",
  "CO",
  "PE",
  "VE",
  "ZA",
  "IN",
]);

/**
 * The first day of the week in a locale. Reads `Intl.Locale`'s week info (ISO numbering, 7 is
 * Sunday) and falls back to a region table when the engine lacks it.
 */
export function weekStartOf(locale: string | undefined): WeekDay {
  try {
    const intl = new Intl.Locale(locale ?? "en-US");
    const withInfo = intl as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (withInfo.getWeekInfo?.() ?? withInfo.weekInfo)?.firstDay;
    if (typeof first === "number") return (first % 7) as WeekDay;
    const region = intl.maximize().region;
    return region !== undefined && SUNDAY_REGIONS.has(region) ? 0 : 1;
  } catch {
    return 1;
  }
}
