const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/**
 * A comment's age as `just now`, `5 minutes ago`, `3 hours ago`, `2 days ago`, or the date from
 * seven days on. Values are floored, so `59m 59s` is `59 minutes ago` and never rounds up an hour.
 */
export function formatRelative(createdAt: number, now: number): string {
  const age = Math.max(0, now - createdAt);
  if (age < MINUTE) return "just now";
  if (age < HOUR) return relative.format(-Math.floor(age / MINUTE), "minute");
  if (age < DAY) return relative.format(-Math.floor(age / HOUR), "hour");
  if (age < 7 * DAY) return relative.format(-Math.floor(age / DAY), "day");
  return new Date(createdAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
