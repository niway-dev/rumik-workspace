import { describe, expect, it } from "vitest";
import { barSpan, calendarWindow, dayOffset, weekTicks } from "./window";

const lane = (
  today: string,
  sprints: { startsOn: string; endsOn: string; state: string }[] = [],
) => ({
  today,
  sprints,
});

describe("calendarWindow", () => {
  it("has no window without a lane", () => {
    expect(calendarWindow([])).toBeNull();
  });

  it("runs two weeks before the earliest today to ten weeks after the latest", () => {
    const window = calendarWindow([lane("2026-12-17"), lane("2026-12-18")]);
    expect(window).toMatchObject({ from: "2026-12-03", to: "2027-02-26" });
    expect(window?.days).toBe(86);
  });

  it("widens to hold an open sprint whole, past either end", () => {
    const window = calendarWindow([
      lane("2026-12-17", [
        { startsOn: "2026-11-01", endsOn: "2026-12-20", state: "ended" },
        { startsOn: "2027-03-01", endsOn: "2027-03-14", state: "upcoming" },
      ]),
    ]);
    expect(window).toMatchObject({ from: "2026-11-01", to: "2027-03-14" });
  });

  it("never widens for a closed sprint", () => {
    const window = calendarWindow([
      lane("2026-12-17", [{ startsOn: "2025-01-06", endsOn: "2025-01-19", state: "closed" }]),
    ]);
    expect(window?.from).toBe("2026-12-03");
  });
});

describe("barSpan and dayOffset", () => {
  const window = calendarWindow([lane("2026-12-17")])!;

  it("places a sprint by its start and length, ends inclusive", () => {
    expect(barSpan(window, { startsOn: "2026-12-07", endsOn: "2026-12-20" })).toEqual({
      start: 4,
      length: 14,
    });
  });

  it("clips a sprint that starts before the window and hides one wholly outside", () => {
    expect(barSpan(window, { startsOn: "2026-11-23", endsOn: "2026-12-06" })).toEqual({
      start: 0,
      length: 4,
    });
    expect(barSpan(window, { startsOn: "2026-10-01", endsOn: "2026-10-14" })).toBeNull();
  });

  it("counts a span across a DST change in whole days", () => {
    // The US clocks went forward on 2027-03-14: the local midnights are 23 hours apart.
    const spring = calendarWindow([lane("2027-03-10")])!;
    expect(barSpan(spring, { startsOn: "2027-03-13", endsOn: "2027-03-15" })?.length).toBe(3);
  });

  it("offsets today and refuses a day outside", () => {
    expect(dayOffset(window, "2026-12-17")).toBe(14);
    expect(dayOffset(window, "2026-01-01")).toBeNull();
  });
});

describe("weekTicks", () => {
  it("ticks every seventh day from the first", () => {
    const ticks = weekTicks(calendarWindow([lane("2026-12-17")])!);
    expect(ticks.slice(0, 3)).toEqual([
      { offset: 0, day: "2026-12-03" },
      { offset: 7, day: "2026-12-10" },
      { offset: 14, day: "2026-12-17" },
    ]);
  });
});
