import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DayView, toDayViewGroups, type DayViewGroup } from "./day-view";
import { IssueDateFields } from "./issue-date-fields";
import { SyncFooter, formatLastSynced } from "./sync-footer";

const item = (id: string, over: Partial<DayViewGroup["items"][number]> = {}) => ({
  id,
  issueKey: `RUM-${id}`,
  title: `Issue ${id}`,
  statusCategory: "unstarted" as const,
  statusName: "Todo",
  priority: 2 as const,
  labels: [],
  assigneeName: "Ana",
  onOpen: vi.fn(),
  ...over,
});

const LEASE_NOW = 1_700_000_000_000;

describe("DayView", () => {
  it("shows the syncing notice and no empty message before the scopes are ready (AC16)", () => {
    render(<DayView syncing groups={[]} emptyMessage="Nothing due." />);
    expect(screen.getByRole("status")).toHaveTextContent("Syncing your workspace");
    expect(screen.queryByText("Nothing due.")).toBeNull();
  });

  it("shows the empty message when ready with no groups", () => {
    render(<DayView groups={[]} emptyMessage="Nothing due." />);
    expect(screen.getByText("Nothing due.")).toBeInTheDocument();
  });

  it("renders one headed section per non-empty group and opens an issue", () => {
    const first = item("1");
    render(
      <DayView
        emptyMessage="-"
        groups={[
          { id: "overdue", heading: "Overdue", items: [first] },
          { id: "today", heading: "Today", items: [] },
          { id: "tomorrow", heading: "Tomorrow", items: [item("2")] },
        ]}
      />,
    );
    expect(screen.getByRole("heading", { name: /Overdue/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^Today/ })).toBeNull();
    expect(screen.getByRole("heading", { name: /Tomorrow/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Issue 1" }));
    expect(first.onOpen).toHaveBeenCalled();
  });

  it("shows an unsynced create as not synced yet inside its group (AC19)", () => {
    render(
      <DayView
        emptyMessage="-"
        groups={[
          {
            id: "today",
            heading: "Today",
            items: [item("1", { issueKey: null, unsynced: true, title: "Fresh" })],
          },
        ]}
      />,
    );
    expect(screen.getByText("Not synced yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fresh" })).toBeEnabled();
  });

  it("draws the lease chip with the minutes left, and nothing without a holder (AC22)", () => {
    render(
      <DayView
        emptyMessage="-"
        groups={[
          {
            id: "today",
            heading: "Today",
            items: [
              item("1", {
                lease: {
                  agentName: "Builder",
                  expiresAt: LEASE_NOW + 12 * 60_000,
                  runUrlMode: "text",
                  now: LEASE_NOW,
                },
              }),
              item("2", { lease: null }),
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText("Builder")).toBeInTheDocument();
    expect(screen.getAllByText(/12m left/)).toHaveLength(1);
  });

  it("renders a notice above the groups", () => {
    render(<DayView groups={[]} emptyMessage="-" notice={<p>Zone fallback</p>} />);
    expect(screen.getByText("Zone fallback")).toBeInTheDocument();
  });
});

describe("IssueDateFields", () => {
  // An empty date opens the calendar on the current month, and these tests pick December 2026 days.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (start: string | null, due: string | null, disabled = false) => {
    const onChange = vi.fn();
    render(
      <IssueDateFields startDate={start} dueDate={due} disabled={disabled} onChange={onChange} />,
    );
    return onChange;
  };
  const open = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const pickDay = (text: RegExp) => fireEvent.click(screen.getByRole("button", { name: text }));

  it("has no native date input (decision 3)", () => {
    const { container } = render(
      <IssueDateFields startDate={null} dueDate={null} onChange={vi.fn()} />,
    );
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });

  it("sets and changes the start and due dates (AC25)", () => {
    const onChange = setup(null, "2026-12-20");
    open("Start date");
    pickDay(/December 15th, 2026/);
    expect(onChange).toHaveBeenLastCalledWith({ startDate: "2026-12-15" });
    open("Due date");
    pickDay(/December 22nd, 2026/);
    expect(onChange).toHaveBeenLastCalledWith({ dueDate: "2026-12-22" });
  });

  it("clears a date with the Clear preset (AC25)", () => {
    const onChange = setup("2026-12-15", "2026-12-20");
    open("Start date");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenLastCalledWith({ startDate: null });
  });

  it("offers nothing to clear on an empty date", () => {
    setup(null, null);
    open("Due date");
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  });

  it("shows an inline error and sends nothing for an out-of-order pair (AC25)", () => {
    const onChange = setup("2026-12-15", "2026-12-20");
    open("Start date");
    pickDay(/December 25th, 2026/);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Start date must be on or before");
    open("Due date");
    pickDay(/December 10th, 2026/);
    expect(onChange).not.toHaveBeenCalled();
    // A valid change clears the error.
    open("Due date");
    pickDay(/December 30th, 2026/);
    expect(onChange).toHaveBeenCalledWith({ dueDate: "2026-12-30" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables both triggers", () => {
    setup("2026-12-15", "2026-12-20", true);
    expect(screen.getByRole("button", { name: "Start date" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Due date" })).toBeDisabled();
  });
});

describe("SyncFooter last synced line (AC24)", () => {
  const drawer = { items: [], reasonOf: () => "", onCopy: vi.fn(), onDismiss: vi.fn() };
  const NOW = Date.parse("2026-12-12T12:00:00Z");

  it("formats the age relative to now", () => {
    expect(formatLastSynced(NOW - 20_000, NOW)).toBe("just now");
    expect(formatLastSynced(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
    expect(formatLastSynced(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
    expect(formatLastSynced(NOW - 3 * 86_400_000, NOW)).toBe("3 d ago");
  });

  it.each(["offline", "error"] as const)("shows the stored time while %s", (state) => {
    render(
      <SyncFooter
        {...drawer}
        now={NOW}
        status={{ state, pending: 0, rejected: 0, lastSyncedAt: NOW - 5 * 60_000 }}
      />,
    );
    expect(screen.getByText("Last synced 5 min ago")).toBeInTheDocument();
  });

  it("says never synced when offline with no stored time", () => {
    render(
      <SyncFooter
        {...drawer}
        now={NOW}
        status={{ state: "offline", pending: 0, rejected: 0, lastSyncedAt: null }}
      />,
    );
    expect(screen.getByText("Never synced on this device")).toBeInTheDocument();
  });

  it("shows no line while idle or syncing, or when the field is not provided", () => {
    const { rerender } = render(
      <SyncFooter
        {...drawer}
        now={NOW}
        status={{ state: "idle", pending: 0, rejected: 0, lastSyncedAt: NOW }}
      />,
    );
    expect(screen.queryByText(/Last synced|Never synced/)).toBeNull();
    rerender(
      <SyncFooter {...drawer} now={NOW} status={{ state: "offline", pending: 0, rejected: 0 }} />,
    );
    expect(screen.queryByText(/Last synced|Never synced/)).toBeNull();
    expect(within(document.body).getByRole("status")).toHaveTextContent("Offline");
  });
});

describe("toDayViewGroups", () => {
  const source = (over: Record<string, unknown> = {}) => ({
    id: "i1",
    key: "RUM-1",
    title: "One",
    unsynced: false,
    statusName: "Todo",
    statusCategory: null,
    priority: 9,
    lease: null,
    ...over,
  });

  it("maps rows, falls back on an unknown status or priority, and opens the source", () => {
    const open = vi.fn();
    const one = source();
    const [group] = toDayViewGroups(
      [{ id: "today", items: [one] }],
      (g) => `H-${g.id}`,
      open,
      "link",
    );
    expect(group).toMatchObject({ id: "today", heading: "H-today" });
    expect(group!.items[0]).toMatchObject({
      issueKey: "RUM-1",
      statusCategory: "unstarted",
      priority: 0,
      assigneeName: null,
    });
    group!.items[0]!.onOpen();
    expect(open).toHaveBeenCalledWith(one);
  });

  it("gives the lease chip the run URL mode of the host", () => {
    const lease = { agentName: "Builder", expiresAt: 1, runUrl: "https://ci.example.com/1" };
    const [group] = toDayViewGroups(
      [{ id: "today", items: [source({ lease })] }],
      () => "H",
      vi.fn(),
      "text",
    );
    expect(group!.items[0]!.lease).toEqual({ ...lease, runUrlMode: "text" });
  });
});
