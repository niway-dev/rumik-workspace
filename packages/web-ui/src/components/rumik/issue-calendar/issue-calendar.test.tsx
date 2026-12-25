import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueCalendar, type CalendarCardItem, type IssueCalendarProps } from "./issue-calendar";

type Item = CalendarCardItem;
type Sprint = NonNullable<IssueCalendarProps<Item>["sprints"]>[number];

const sprint = (over: Partial<Sprint> & { id: string }): Sprint => ({
  label: `Sprint ${over.id}`,
  startsOn: "2026-12-08",
  endsOn: "2026-12-10",
  state: "active",
  ...over,
});

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  issueKey: id.toUpperCase(),
  title: `Title ${id}`,
  statusCategory: "unstarted",
  statusName: "Todo",
  ...over,
});

// Six weeks of December 2026 from Monday 2026-11-30.
const DAYS = Array.from({ length: 42 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 10, 30 + index)).toISOString().slice(0, 10);
  return { date, inMonth: date.startsWith("2026-12") };
});
const WEEKS = Array.from({ length: 6 }, (_, week) => DAYS.slice(week * 7, week * 7 + 7));

function setup(over: Partial<IssueCalendarProps<Item>> = {}) {
  const props: IssueCalendarProps<Item> = {
    weeks: WEEKS,
    monthLabel: "December 2026",
    weekdayLabels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    today: "2026-12-18",
    byDay: new Map([["2026-12-18", [item("a")]]]),
    unscheduled: [item("t")],
    onPreviousMonth: vi.fn(),
    onNextMonth: vi.fn(),
    onToday: vi.fn(),
    moveBlock: () => null,
    onMove: vi.fn(),
    onOpen: vi.fn(),
    ...over,
  };
  return { props, ...render(<IssueCalendar {...props} />) };
}

const cell = (date: string) =>
  document.querySelector<HTMLElement>(`[data-calendar-day="${date}"]`)!;
const card = (id: string) => document.querySelector<HTMLElement>(`[data-calendar-card="${id}"]`)!;

// jsdom has no layout: the pointer is "over" whichever day the test names.
function overDay(date: string | null) {
  document.elementsFromPoint = () => (date === null ? [] : [cell(date)]);
}

afterEach(() => {
  // @ts-expect-error jsdom does not define it; tests add and remove it.
  delete document.elementsFromPoint;
});

const drag = (id: string, to: string | null, release = true) => {
  fireEvent.pointerDown(card(id), { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
  overDay(to);
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 80 });
  if (release) fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
};

describe("IssueCalendar", () => {
  it("tells an issue that waits to sync from a private draft", () => {
    setup({
      unscheduled: [
        item("u", { issueKey: null, unsynced: true }),
        item("d", { issueKey: null, draft: true }),
      ],
    });
    expect(card("u")).toHaveTextContent("Not synced yet");
    expect(card("d")).toHaveTextContent("DRAFT");
  });

  it("draws six weeks, the weekday names, the issue on its day and the tray", () => {
    setup();
    expect(screen.getByText("December 2026", { selector: "h2" })).toBeInTheDocument();
    expect(document.querySelectorAll("[data-calendar-day]")).toHaveLength(42);
    expect(within(cell("2026-12-18")).getByText("Title a")).toBeInTheDocument();
    const tray = screen.getByRole("complementary", { name: "No due date" });
    expect(within(tray).getByText("Title t")).toBeInTheDocument();
    // No hour grid or timeline option anywhere.
    expect(screen.queryByText(/timeline|week view|day view/i)).toBeNull();
  });

  it("marks today and leaves the other days plain", () => {
    setup();
    const marked = document.querySelectorAll("[aria-current='date']");
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveTextContent("18");
  });

  it("collapses and reopens the tray", async () => {
    const user = userEvent.setup();
    setup();
    const toggle = screen.getByRole("button", { name: /No due date/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Title t")).toBeNull();
    await user.click(toggle);
    expect(screen.getByText("Title t")).toBeInTheDocument();
  });

  it("shows three issues a day and the rest behind '+N more'", async () => {
    const user = userEvent.setup();
    const five = ["a", "b", "c", "d", "e"].map((id) => item(id));
    setup({ byDay: new Map([["2026-12-10", five]]), unscheduled: [] });
    expect(within(cell("2026-12-10")).queryByText("Title d")).toBeNull();
    await user.click(screen.getByRole("button", { name: "+2 more" }));
    expect(within(cell("2026-12-10")).getByText("Title e")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(within(cell("2026-12-10")).queryByText("Title e")).toBeNull();
  });

  it("navigates months", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(screen.getByRole("button", { name: "Next month" }));
    await user.click(screen.getByRole("button", { name: "Today" }));
    expect(props.onPreviousMonth).toHaveBeenCalledOnce();
    expect(props.onNextMonth).toHaveBeenCalledOnce();
    expect(props.onToday).toHaveBeenCalledOnce();
  });

  it("opens an issue on click", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.click(card("a"));
    expect(props.onOpen).toHaveBeenCalledOnce();
  });

  it("reports a drop on another day and does not open the issue", () => {
    const { props } = setup();
    drag("a", "2026-12-22");
    expect(props.onMove).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "2026-12-22");
    fireEvent.click(card("a"));
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("moves a card from the tray onto a day", () => {
    const { props } = setup();
    drag("t", "2026-12-05");
    expect(props.onMove).toHaveBeenCalledWith(expect.objectContaining({ id: "t" }), "2026-12-05");
  });

  it("does nothing for a drop outside the grid, a tiny movement or a cancelled drag", () => {
    const { props } = setup();
    drag("a", null);
    expect(props.onMove).not.toHaveBeenCalled();

    fireEvent.pointerDown(card("a"), { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    overDay("2026-12-22");
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 11, clientY: 11 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 11, clientY: 11 });
    expect(props.onMove).not.toHaveBeenCalled();

    drag("a", "2026-12-22", false);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("does not open the issue when the button is released after Escape", () => {
    vi.useFakeTimers();
    try {
      const { props } = setup();
      drag("a", "2026-12-22", false);
      fireEvent.keyDown(window, { key: "Escape" });
      vi.runAllTimers();
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.click(card("a"));
      vi.runAllTimers();
      expect(props.onOpen).not.toHaveBeenCalled();
      fireEvent.click(card("a"));
      expect(props.onOpen).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the day a card was dropped on", () => {
    const five = ["a", "b", "c", "d", "e"].map((id) => item(id));
    setup({ byDay: new Map([["2026-12-10", five]]), unscheduled: [item("t")] });
    expect(within(cell("2026-12-10")).queryByText("Title e")).toBeNull();
    drag("t", "2026-12-10");
    expect(within(cell("2026-12-10")).getByText("Title e")).toBeInTheDocument();
  });

  it("highlights the day under a held card", () => {
    setup();
    drag("a", "2026-12-22", false);
    expect(cell("2026-12-22").getAttribute("class")).not.toBe(
      cell("2026-12-23").getAttribute("class"),
    );
    act(() => {
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    });
  });

  it("refuses to drag a blocked card and shows the reason as its tooltip", () => {
    const { props } = setup({
      moveBlock: () => "You can view this team but not edit it",
    });
    expect(card("a")).toHaveAttribute("title", "You can view this team but not edit it");
    drag("a", "2026-12-22");
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("survives a rejected move", async () => {
    const onMove = vi.fn().mockRejectedValue(new Error("nope"));
    setup({ onMove });
    drag("a", "2026-12-22");
    await act(async () => {});
    expect(onMove).toHaveBeenCalledOnce();
  });

  it("draws sprint bands with state, label and placement inside the first day cell", () => {
    setup({
      sprints: [sprint({ id: "s1", label: "Sprint 1", state: "closing" })],
    });
    const band = document.querySelector<HTMLElement>('[data-calendar-sprint-band="s1"]');
    expect(band).not.toBeNull();
    expect(band).toHaveAttribute("data-sprint-state", "closing");
    expect(band).toHaveAttribute("data-start-col", "1");
    expect(band).toHaveAttribute("data-span-cols", "3");
    expect(band).toHaveAttribute("data-starts-in-week", "true");
    expect(band).toHaveAttribute("data-ends-in-week", "true");
    expect(band).toHaveStyle({ gridColumn: "2 / span 3" });
    expect(document.querySelectorAll("[data-calendar-sprint-band]")).toHaveLength(1);
    const layer = document.querySelector<HTMLElement>("[data-calendar-sprint-layer]");
    expect(layer).toHaveAttribute("aria-hidden", "true");
    expect(within(layer!).queryByRole("button")).toBeNull();
    expect(within(cell("2026-12-08")).getByText("Sprint 1")).toBeInTheDocument();
  });

  it("clips a multi-week sprint to each week and labels its first visible column", () => {
    setup({
      sprints: [
        sprint({
          id: "s2",
          label: "Sprint 2",
          startsOn: "2026-12-09",
          endsOn: "2026-12-22",
        }),
      ],
      onOpenSprint: vi.fn(),
    });
    const bands = [...document.querySelectorAll<HTMLElement>('[data-calendar-sprint-band="s2"]')];
    expect(
      bands.map((band) => ({
        startCol: band.dataset.startCol,
        spanCols: band.dataset.spanCols,
        startsInWeek: band.dataset.startsInWeek,
        endsInWeek: band.dataset.endsInWeek,
      })),
    ).toEqual([
      { startCol: "2", spanCols: "5", startsInWeek: "true", endsInWeek: "false" },
      { startCol: "0", spanCols: "7", startsInWeek: "false", endsInWeek: "false" },
      { startCol: "0", spanCols: "2", startsInWeek: "false", endsInWeek: "true" },
    ]);
    expect(screen.getAllByRole("button", { name: /^Sprint 2,/ })).toHaveLength(3);
    for (const date of ["2026-12-09", "2026-12-14", "2026-12-21"]) {
      expect(within(cell(date)).getByRole("button", { name: /^Sprint 2,/ })).toBeInTheDocument();
    }
  });

  it("calls onOpenSprint with the clicked sprint and includes its state in the name", async () => {
    const user = userEvent.setup();
    const onOpenSprint = vi.fn();
    setup({ sprints: [sprint({ id: "s1", label: "Sprint 1" })], onOpenSprint });
    const label = screen.getByRole("button", {
      name: "Sprint 1, 2026-12-08 to 2026-12-10, Active",
    });
    await user.click(label);
    expect(onOpenSprint).toHaveBeenCalledWith("s1");
  });

  it("keeps the band layer out of pointer events while a banded day still receives a drop", () => {
    const { props } = setup({
      sprints: [sprint({ id: "s1", label: "Sprint 1" })],
      onOpenSprint: vi.fn(),
    });
    const layer = document.querySelector<HTMLElement>("[data-calendar-sprint-layer]");
    expect(layer).not.toBeNull();
    expect(layer).toHaveStyle({ pointerEvents: "none" });
    expect(screen.getByRole("button", { name: /^Sprint 1,/ })).toHaveStyle({
      pointerEvents: "auto",
    });
    drag("a", "2026-12-22");
    expect(props.onMove).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "2026-12-22");
  });
});
