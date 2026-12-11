import { describe, expect, it } from "vitest";
import { formatRelative } from "./format-relative";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatRelative", () => {
  it("says just now under a minute, and for a clock that runs ahead", () => {
    expect(formatRelative(NOW, NOW)).toBe("just now");
    expect(formatRelative(NOW - (MINUTE - 1), NOW)).toBe("just now");
    expect(formatRelative(NOW + 5 * MINUTE, NOW)).toBe("just now");
  });

  it("floors minutes, hours and days", () => {
    expect(formatRelative(NOW - MINUTE, NOW)).toBe("1 minute ago");
    expect(formatRelative(NOW - (HOUR - 1), NOW)).toBe("59 minutes ago");
    expect(formatRelative(NOW - HOUR, NOW)).toBe("1 hour ago");
    expect(formatRelative(NOW - (DAY - 1), NOW)).toBe("23 hours ago");
    expect(formatRelative(NOW - DAY, NOW)).toBe("1 day ago");
    expect(formatRelative(NOW - (7 * DAY - 1), NOW)).toBe("6 days ago");
  });

  it("falls back to the date from seven days on", () => {
    const sevenDaysAgo = NOW - 7 * DAY;
    expect(formatRelative(sevenDaysAgo, NOW)).toBe(
      new Date(sevenDaysAgo).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    );
    expect(formatRelative(Date.UTC(2026, 0, 15, 12), NOW)).toBe("Jan 15, 2026");
  });
});
