import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MOVE_REFUSALS } from "../board-moves";
import { CALENDAR_REFUSALS, calendarMoveBlock, useIssueCalendar } from "../issue-calendar";
import { displayToSave } from "../team-views";

type Row = {
  id: string;
  dueDate: string | null;
  startDate: string | null;
  priority: number;
  sortKey: string;
};

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  dueDate: null,
  startDate: null,
  priority: 0,
  sortKey: id,
  ...over,
});

describe("calendarMoveBlock", () => {
  it("lets a writer drag a synced card", () => {
    expect(
      calendarMoveBlock({ canWrite: true, draftMode: false }, { draft: false, unsynced: false }),
    ).toBeNull();
  });

  it("refuses a read-only member first", () => {
    expect(
      calendarMoveBlock({ canWrite: false, draftMode: true }, { draft: true, unsynced: true }),
    ).toBe(CALENDAR_REFUSALS.readOnly);
  });

  it("refuses every drag in Draft mode", () => {
    expect(
      calendarMoveBlock({ canWrite: true, draftMode: true }, { draft: false, unsynced: false }),
    ).toBe(CALENDAR_REFUSALS.draftMode);
  });

  it("refuses a card created in the current draft", () => {
    expect(
      calendarMoveBlock({ canWrite: true, draftMode: false }, { draft: true, unsynced: false }),
    ).toBe(MOVE_REFUSALS.draftCreate);
  });
});

describe("useIssueCalendar", () => {
  const base = (items: Row[], write = vi.fn().mockResolvedValue(undefined)) => ({
    items,
    today: "2026-12-18",
    weekStartsOn: 1 as const,
    write,
  });

  it("starts on today's month with six weeks that start on Monday", () => {
    const { result } = renderHook(() => useIssueCalendar(base([])));
    expect(result.current.monthLabel).toBe("December 2026");
    expect(result.current.weeks).toHaveLength(6);
    expect(result.current.weeks[0]![0]!.date).toBe("2026-11-30");
    expect(result.current.weekdayLabels).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });

  it("starts the week on Sunday when asked", () => {
    const { result } = renderHook(() => useIssueCalendar({ ...base([]), weekStartsOn: 7 }));
    expect(result.current.weekdayLabels[0]).toBe("Sun");
    expect(result.current.weeks[0]![0]!.date).toBe("2026-11-29");
  });

  it("places issues on their due date and the rest in the tray", () => {
    const { result } = renderHook(() =>
      useIssueCalendar(base([row("a", { dueDate: "2026-12-20" }), row("b")])),
    );
    expect(result.current.byDay.get("2026-12-20")?.map((item) => item.id)).toEqual(["a"]);
    expect(result.current.unscheduled.map((item) => item.id)).toEqual(["b"]);
  });

  it("moves between months and back to today", () => {
    const { result } = renderHook(() => useIssueCalendar(base([])));
    act(() => result.current.onNextMonth());
    expect(result.current.monthLabel).toBe("January 2027");
    act(() => result.current.onPreviousMonth());
    act(() => result.current.onPreviousMonth());
    expect(result.current.monthLabel).toBe("November 2026");
    act(() => result.current.onToday());
    expect(result.current.monthLabel).toBe("December 2026");
  });

  it("writes the due date, moving the start date along when the drop is before it", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const item = row("a", { dueDate: "2026-12-20", startDate: "2026-12-18" });
    const { result } = renderHook(() => useIssueCalendar(base([item], write)));
    await act(() => result.current.onMove(item, "2026-12-10"));
    expect(write).toHaveBeenCalledWith(item, { dueDate: "2026-12-10", startDate: "2026-12-08" });
  });

  it("keeps the card on its new day until the rows catch up", async () => {
    const item = row("a", { dueDate: "2026-12-20" });
    const { result, rerender } = renderHook(
      ({ items }: { items: Row[] }) => useIssueCalendar(base(items)),
      { initialProps: { items: [item] } },
    );
    await act(() => result.current.onMove(item, "2026-12-22"));
    expect(result.current.byDay.get("2026-12-22")?.map((i) => i.id)).toEqual(["a"]);
    expect(result.current.byDay.get("2026-12-20")).toBeUndefined();
    rerender({ items: [{ ...item, dueDate: "2026-12-22" }] });
    expect(result.current.byDay.get("2026-12-22")?.map((i) => i.id)).toEqual(["a"]);
  });

  it("gives a second drop of the same card its own hold", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn().mockResolvedValue(undefined);
      const item = row("a", { dueDate: "2026-12-20" });
      const { result, rerender } = renderHook(
        ({ items }: { items: Row[] }) => useIssueCalendar(base(items, write)),
        { initialProps: { items: [item] } },
      );
      await act(() => result.current.onMove(item, "2026-12-22"));
      rerender({ items: [{ ...item, dueDate: "2026-12-22" }] });
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      const moved = { ...item, dueDate: "2026-12-22" };
      await act(() => result.current.onMove(moved, "2026-12-24"));
      // The first drop's timer would fire here and put the card back on the 22nd.
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(result.current.byDay.get("2026-12-24")?.map((i) => i.id)).toEqual(["a"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts a tray card on the day and moves nothing for the same day", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const tray = row("t");
    const dated = row("d", { dueDate: "2026-12-05" });
    const { result } = renderHook(() => useIssueCalendar(base([tray, dated], write)));
    await act(() => result.current.onMove(dated, "2026-12-05"));
    expect(write).not.toHaveBeenCalled();
    await act(() => result.current.onMove(tray, "2026-12-05"));
    expect(write).toHaveBeenCalledWith(tray, { dueDate: "2026-12-05" });
  });

  it("puts the card back and rethrows when the write fails", async () => {
    const write = vi.fn().mockRejectedValue(new Error("offline"));
    const item = row("a", { dueDate: "2026-12-20" });
    const { result } = renderHook(() => useIssueCalendar(base([item], write)));
    await act(async () => {
      await expect(result.current.onMove(item, "2026-12-22")).rejects.toThrow("offline");
    });
    expect(result.current.byDay.get("2026-12-20")?.map((i) => i.id)).toEqual(["a"]);
    expect(result.current.byDay.get("2026-12-22")).toBeUndefined();
  });
});

describe("displayToSave", () => {
  const list = { layout: "list", groupBy: "none", orderBy: "manual" } as const;
  const board = { layout: "board", groupBy: "status", orderBy: "manual" } as const;
  const stored = { layout: "calendar", groupBy: "status", orderBy: "manual" } as const;

  it("saves a view made on the calendar screen as a calendar", () => {
    expect(displayToSave(list, "calendar").layout).toBe("calendar");
    expect(displayToSave(board, "calendar").layout).toBe("calendar");
  });

  it("leaves a list or board display alone on other screens", () => {
    expect(displayToSave(list, "list")).toBe(list);
    expect(displayToSave(board, undefined)).toBe(board);
  });

  it("replaces a stored calendar by the screen the member is on", () => {
    expect(displayToSave(stored, "board").layout).toBe("board");
    expect(displayToSave(stored, "list").layout).toBe("list");
    expect(displayToSave({ ...stored, groupBy: "priority" }, "board").layout).toBe("list");
  });
});
