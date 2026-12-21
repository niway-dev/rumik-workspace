import { describe, expect, it } from "vitest";
import {
  CALENDAR_WEEKS,
  calendarDropPatch,
  monthGrid,
  monthStartOf,
  placeOnCalendar,
  placeSprintBands,
  shiftMonth,
  type CalendarDay,
  type CalendarSprint,
} from "../calendar";

describe("months", () => {
  it("finds the first of the month and moves across year ends", () => {
    expect(monthStartOf("2026-12-18")).toBe("2026-12-01");
    expect(shiftMonth("2026-12-01", 1)).toBe("2027-01-01");
    expect(shiftMonth("2027-01-01", -1)).toBe("2026-12-01");
    expect(shiftMonth("2026-03-01", -15)).toBe("2024-12-01");
    expect(shiftMonth("2026-03-01", 0)).toBe("2026-03-01");
  });
});

describe("monthGrid", () => {
  it("draws six weeks of seven days from the Monday on or before the first", () => {
    const grid = monthGrid("2026-12-01", 1);
    expect(grid).toHaveLength(CALENDAR_WEEKS);
    expect(grid.every((week) => week.length === 7)).toBe(true);
    // 2026-12-01 is a Tuesday: the grid opens on Monday 2026-11-30.
    expect(grid[0]![0]).toEqual({ date: "2026-11-30", inMonth: false });
    expect(grid[0]![1]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(grid[5]![6]!.date).toBe("2027-01-10");
  });

  it("starts the week on the member's day", () => {
    // Sunday start: Tuesday 2026-12-01 sits in the grid's second column, which opens on 2026-11-29.
    const grid = monthGrid("2026-12-01", 7);
    expect(grid[0]![0]!.date).toBe("2026-11-29");
    expect(grid[0]![2]).toEqual({ date: "2026-12-01", inMonth: true });
  });

  it("opens on the first itself when the month starts on the week start", () => {
    // 2026-06-01 is a Monday.
    expect(monthGrid("2026-06-01", 1)[0]![0]).toEqual({ date: "2026-06-01", inMonth: true });
  });

  it("covers a leap February and flags its neighbours", () => {
    const days = monthGrid("2028-02-01", 1).flat();
    expect(days.filter((day) => day.inMonth)).toHaveLength(29);
    expect(days).toHaveLength(42);
  });
});

describe("placeOnCalendar", () => {
  const issue = (id: string, dueDate: string | null, priority: number, sortKey: string) => ({
    id,
    dueDate,
    priority,
    sortKey,
  });

  it("orders a day by priority, no priority last, then by sortKey", () => {
    const { byDay } = placeOnCalendar([
      issue("none", "2026-12-18", 0, "a"),
      issue("low-b", "2026-12-18", 4, "b"),
      issue("low-a", "2026-12-18", 4, "a"),
      issue("urgent", "2026-12-18", 1, "z"),
    ]);
    expect(byDay.get("2026-12-18")!.map((row) => row.id)).toEqual([
      "urgent",
      "low-a",
      "low-b",
      "none",
    ]);
  });

  it("puts issues without a due date in the tray", () => {
    const { byDay, unscheduled } = placeOnCalendar([
      issue("a", null, 2, "a"),
      issue("b", "2026-12-20", 2, "a"),
    ]);
    expect(unscheduled.map((row) => row.id)).toEqual(["a"]);
    expect([...byDay.keys()]).toEqual(["2026-12-20"]);
  });
});

describe("placeSprintBands", () => {
  // Monday 2026-12-07 through Sunday 2026-12-13.
  const WEEK: CalendarDay[] = monthGrid("2026-12-01", 1)[1]!;
  const sprint = (over: Partial<CalendarSprint> & { id: string }): CalendarSprint => ({
    label: `Sprint ${over.id}`,
    startsOn: "2026-12-08",
    endsOn: "2026-12-10",
    state: "active",
    ...over,
  });

  it("places a sprint wholly inside the week", () => {
    const s = sprint({ id: "s1", startsOn: "2026-12-08", endsOn: "2026-12-10" });
    expect(placeSprintBands(WEEK, [s])).toEqual([
      {
        sprint: s,
        startCol: 1,
        spanCols: 3,
        startsInWeek: true,
        endsInWeek: true,
      },
    ]);
  });

  it("clips a sprint that starts before the week", () => {
    const s = sprint({ id: "s1", startsOn: "2026-11-30", endsOn: "2026-12-09" });
    expect(placeSprintBands(WEEK, [s])).toEqual([
      { sprint: s, startCol: 0, spanCols: 3, startsInWeek: false, endsInWeek: true },
    ]);
  });

  it("clips a sprint that ends after the week", () => {
    const s = sprint({ id: "s1", startsOn: "2026-12-11", endsOn: "2026-12-20" });
    expect(placeSprintBands(WEEK, [s])).toEqual([
      { sprint: s, startCol: 4, spanCols: 3, startsInWeek: true, endsInWeek: false },
    ]);
  });

  it("fills the whole week when a sprint covers it, with neither edge in the week", () => {
    const s = sprint({ id: "s1", startsOn: "2026-11-01", endsOn: "2026-12-31" });
    expect(placeSprintBands(WEEK, [s])).toEqual([
      { sprint: s, startCol: 0, spanCols: 7, startsInWeek: false, endsInWeek: false },
    ]);
  });

  it("places a single-day sprint at its column", () => {
    const s = sprint({ id: "s1", startsOn: "2026-12-13", endsOn: "2026-12-13" });
    expect(placeSprintBands(WEEK, [s])).toEqual([
      { sprint: s, startCol: 6, spanCols: 1, startsInWeek: true, endsInWeek: true },
    ]);
  });

  it("omits sprints entirely before or after the week", () => {
    const before = sprint({ id: "before", startsOn: "2026-11-01", endsOn: "2026-12-06" });
    const after = sprint({ id: "after", startsOn: "2026-12-14", endsOn: "2026-12-31" });
    expect(placeSprintBands(WEEK, [before, after])).toEqual([]);
    expect(placeSprintBands(WEEK, [])).toEqual([]);
  });

  it("orders several visible sprints left to right and keeps each sprint's identity", () => {
    const later = sprint({ id: "b", startsOn: "2026-12-12", endsOn: "2026-12-18" });
    const earlier = sprint({
      id: "a",
      startsOn: "2026-12-01",
      endsOn: "2026-12-08",
      label: "Sprint A",
      state: "closing",
    });
    const placed = placeSprintBands(WEEK, [later, earlier]);
    expect(placed.map((band) => band.sprint.id)).toEqual(["a", "b"]);
    expect(placed[0]).toMatchObject({
      startCol: 0,
      spanCols: 2,
      startsInWeek: false,
      endsInWeek: true,
      sprint: { label: "Sprint A", state: "closing" },
    });
    expect(placed[1]).toMatchObject({
      startCol: 5,
      spanCols: 2,
      startsInWeek: true,
      endsInWeek: false,
    });
  });

  it("returns no bands for an empty week", () => {
    expect(placeSprintBands([], [sprint({ id: "s1" })])).toEqual([]);
  });
});

describe("calendarDropPatch", () => {
  it("writes only the due date when there is no start date", () => {
    expect(calendarDropPatch({ dueDate: "2026-12-18", startDate: null }, "2026-12-22")).toEqual({
      dueDate: "2026-12-22",
    });
  });

  it("writes only the due date when the day is on or after the start date", () => {
    expect(
      calendarDropPatch({ dueDate: "2026-12-18", startDate: "2026-12-10" }, "2026-12-10"),
    ).toEqual({ dueDate: "2026-12-10" });
    expect(
      calendarDropPatch({ dueDate: "2026-12-18", startDate: "2026-12-10" }, "2026-12-30"),
    ).toEqual({ dueDate: "2026-12-30" });
  });

  it("moves the start back by the same number of days when the due date goes before it", () => {
    // Due the 18th, started the 16th (a 2-day span); dropped on the 10th: starts the 8th.
    expect(
      calendarDropPatch({ dueDate: "2026-12-18", startDate: "2026-12-16" }, "2026-12-10"),
    ).toEqual({ dueDate: "2026-12-10", startDate: "2026-12-08" });
  });

  it("moves the start across a month end and a year end", () => {
    expect(
      calendarDropPatch({ dueDate: "2027-01-05", startDate: "2027-01-03" }, "2026-12-30"),
    ).toEqual({ dueDate: "2026-12-30", startDate: "2026-12-28" });
  });

  it("sets the start to the dropped day for a card from the tray", () => {
    expect(calendarDropPatch({ dueDate: null, startDate: "2026-12-20" }, "2026-12-12")).toEqual({
      dueDate: "2026-12-12",
      startDate: "2026-12-12",
    });
    expect(calendarDropPatch({ dueDate: null, startDate: "2026-12-10" }, "2026-12-12")).toEqual({
      dueDate: "2026-12-12",
    });
    expect(calendarDropPatch({ dueDate: null, startDate: null }, "2026-12-12")).toEqual({
      dueDate: "2026-12-12",
    });
  });

  it("falls back to the dropped day when the stored pair was already out of order", () => {
    expect(
      calendarDropPatch({ dueDate: "2026-12-05", startDate: "2026-12-20" }, "2026-12-10"),
    ).toEqual({ dueDate: "2026-12-10", startDate: "2026-12-10" });
  });
});
