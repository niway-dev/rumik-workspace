import { describe, expect, it } from "vitest";
import {
  addDays,
  civilDateInZone,
  daysBetween,
  isCivilDate,
  isValidTimeZone,
  isoWeekday,
  resolveTimeZone,
  weekEndOf,
  weekStartOf,
} from "../days";

describe("time zones", () => {
  it("accepts real IANA names and rejects unknown ones", () => {
    expect(isValidTimeZone("America/Lima")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("resolveTimeZone skips invalid and empty candidates, then falls back to UTC", () => {
    expect(resolveTimeZone(["Not/AZone", null, undefined, "Asia/Tokyo", "America/Lima"])).toBe(
      "Asia/Tokyo",
    );
    expect(resolveTimeZone(["Not/AZone", null])).toBe("UTC");
    expect(resolveTimeZone([])).toBe("UTC");
  });
});

describe("civilDateInZone", () => {
  it("America/Lima (UTC-5, no DST) flips at local midnight", () => {
    // 23:30 Lima on 2026-06-15 is 04:30Z on 2026-06-16.
    expect(civilDateInZone(Date.UTC(2026, 5, 16, 4, 30), "America/Lima")).toBe("2026-06-15");
    // 00:30 Lima on 2026-06-16 is 05:30Z.
    expect(civilDateInZone(Date.UTC(2026, 5, 16, 5, 30), "America/Lima")).toBe("2026-06-16");
  });

  it("Asia/Tokyo (UTC+9) is a day ahead of UTC late in the UTC day", () => {
    // 23:30 Tokyo on 2026-06-15 is 14:30Z the same UTC day.
    expect(civilDateInZone(Date.UTC(2026, 5, 15, 14, 30), "Asia/Tokyo")).toBe("2026-06-15");
    // 00:30 Tokyo on 2026-06-16 is 15:30Z on 2026-06-15.
    expect(civilDateInZone(Date.UTC(2026, 5, 15, 15, 30), "Asia/Tokyo")).toBe("2026-06-16");
  });

  it("America/New_York across the spring-forward day 2026-03-08", () => {
    // 23:30 EST on 03-07 is 04:30Z on 03-08.
    expect(civilDateInZone(Date.UTC(2026, 2, 8, 4, 30), "America/New_York")).toBe("2026-03-07");
    // 00:30 EST on 03-08 is 05:30Z.
    expect(civilDateInZone(Date.UTC(2026, 2, 8, 5, 30), "America/New_York")).toBe("2026-03-08");
    // 23:30 EDT on 03-08 is 03:30Z on 03-09.
    expect(civilDateInZone(Date.UTC(2026, 2, 9, 3, 30), "America/New_York")).toBe("2026-03-08");
    // 00:30 EDT on 03-09 is 04:30Z.
    expect(civilDateInZone(Date.UTC(2026, 2, 9, 4, 30), "America/New_York")).toBe("2026-03-09");
  });

  it("America/New_York across the fall-back day 2026-11-01", () => {
    // 23:30 EDT on 10-31 is 03:30Z on 11-01.
    expect(civilDateInZone(Date.UTC(2026, 10, 1, 3, 30), "America/New_York")).toBe("2026-10-31");
    // 00:30 EDT on 11-01 is 04:30Z.
    expect(civilDateInZone(Date.UTC(2026, 10, 1, 4, 30), "America/New_York")).toBe("2026-11-01");
    // 23:30 EST on 11-01 is 04:30Z on 11-02 (the day is 25 hours long).
    expect(civilDateInZone(Date.UTC(2026, 10, 2, 4, 30), "America/New_York")).toBe("2026-11-01");
    // 00:30 EST on 11-02 is 05:30Z.
    expect(civilDateInZone(Date.UTC(2026, 10, 2, 5, 30), "America/New_York")).toBe("2026-11-02");
  });

  it("is stable across repeated calls (formatter cache)", () => {
    const now = Date.UTC(2026, 5, 16, 4, 30);
    expect(civilDateInZone(now, "America/Lima")).toBe(civilDateInZone(now, "America/Lima"));
  });
});

describe("addDays", () => {
  it("crosses month, year and leap-year boundaries", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2024-02-29", 1)).toBe("2024-03-01");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-12-09", 0)).toBe("2026-12-09");
    expect(addDays("2026-12-09", 30)).toBe("2027-01-08");
  });

  it("zero-pads years to four digits", () => {
    expect(addDays("0099-12-31", 1)).toBe("0100-01-01");
  });

  it("is not affected by DST (pure calendar math)", () => {
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
  });

  it("rejects a value that is not a civil date", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("tomorrow", 1)).toThrow(RangeError);
  });
});

describe("isoWeekday", () => {
  it("numbers Monday 1 to Sunday 7", () => {
    expect(isoWeekday("2026-12-07")).toBe(1);
    expect(isoWeekday("2026-12-09")).toBe(3);
    expect(isoWeekday("2026-12-12")).toBe(6);
    expect(isoWeekday("2026-12-13")).toBe(7);
  });
});

describe("weekStartOf and weekEndOf", () => {
  it("weeks starting on Monday", () => {
    expect(weekStartOf("2026-12-09")).toBe("2026-12-07");
    expect(weekStartOf("2026-12-09", 1)).toBe("2026-12-07");
    expect(weekStartOf("2026-12-07", 1)).toBe("2026-12-07");
    expect(weekStartOf("2026-12-13", 1)).toBe("2026-12-07");
    expect(weekEndOf("2026-12-09", 1)).toBe("2026-12-13");
  });

  it("weeks starting on Sunday", () => {
    expect(weekStartOf("2026-12-09", 7)).toBe("2026-12-06");
    expect(weekStartOf("2026-12-13", 7)).toBe("2026-12-13");
    expect(weekStartOf("2026-12-12", 7)).toBe("2026-12-06");
    expect(weekEndOf("2026-12-09", 7)).toBe("2026-12-12");
  });

  it("crosses a year boundary", () => {
    expect(weekStartOf("2027-01-01", 1)).toBe("2026-12-28");
    expect(weekEndOf("2027-01-01", 1)).toBe("2027-01-03");
  });
});

describe("daysBetween", () => {
  it("returns b minus a in whole days", () => {
    expect(daysBetween("2026-12-31", "2027-01-02")).toBe(2);
    expect(daysBetween("2027-01-02", "2026-12-31")).toBe(-2);
    expect(daysBetween("2026-12-09", "2026-12-09")).toBe(0);
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
  });
});

describe("isCivilDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isCivilDate("2026-12-09")).toBe(true);
    expect(isCivilDate("2024-02-29")).toBe(true);
    expect(isCivilDate("2026-02-29")).toBe(false);
    expect(isCivilDate("2026-13-01")).toBe(false);
    expect(isCivilDate("2026-00-10")).toBe(false);
    expect(isCivilDate("2026-2-9")).toBe(false);
    expect(isCivilDate("20261209")).toBe(false);
    expect(isCivilDate("2026-12-09T00:00:00Z")).toBe(false);
    expect(isCivilDate("")).toBe(false);
  });
});
