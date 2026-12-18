import { describe, expect, it } from "vitest";
import { addDays, parseIsoDay, toIsoDay, weekStartOf } from "./date-iso";

describe("parseIsoDay / toIsoDay", () => {
  it("round-trips a day by its local year, month and day", () => {
    const date = parseIsoDay("2026-12-20");
    expect(date).not.toBeNull();
    expect([date?.getFullYear(), date?.getMonth(), date?.getDate()]).toEqual([2026, 11, 20]);
    expect(toIsoDay(date as Date)).toBe("2026-12-20");
  });

  it.each(["", "2026-12", "2026-13-01", "2026-02-30", "20261220", "tomorrow"])(
    "rejects %j",
    (text) => {
      expect(parseIsoDay(text)).toBeNull();
    },
  );

  it("treats null and undefined as no day", () => {
    expect(parseIsoDay(null)).toBeNull();
    expect(parseIsoDay(undefined)).toBeNull();
  });
});

describe("addDays", () => {
  it("crosses month and year ends and leaves the original alone", () => {
    const start = new Date(2026, 11, 30);
    expect(toIsoDay(addDays(start, 3))).toBe("2027-01-02");
    expect(toIsoDay(addDays(start, -30))).toBe("2026-11-30");
    expect(toIsoDay(start)).toBe("2026-12-30");
  });
});

describe("weekStartOf", () => {
  it("starts the week on Sunday in the US and on Monday in most of Europe", () => {
    expect(weekStartOf("en-US")).toBe(0);
    expect(weekStartOf("es-ES")).toBe(1);
    expect(weekStartOf("de-DE")).toBe(1);
  });

  it("falls back to Monday for a tag it cannot read", () => {
    expect(weekStartOf("not a locale!!")).toBe(1);
  });
});
