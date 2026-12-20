import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  SprintCalendar,
  type CalendarLaneView,
  type CalendarSprint,
  type SprintCalendarProps,
} from "./sprint-calendar";

const sprint = (over: Partial<CalendarSprint> & { id: string }): CalendarSprint => ({
  label: "Sprint 1",
  name: null,
  startsOn: "2026-12-07",
  endsOn: "2026-12-20",
  state: "active",
  issueCount: 0,
  unfinishedCount: 0,
  nextLabel: null,
  startNext: null,
  ...over,
});

const lane = (over: Partial<CalendarLaneView> & { teamId: string }): CalendarLaneView => ({
  teamKey: "CORE",
  teamName: "Core",
  ready: true,
  zone: "America/Lima",
  today: "2026-12-17",
  canManage: true,
  sprints: [],
  ...over,
});

const LANES: CalendarLaneView[] = [
  lane({
    teamId: "t1",
    sprints: [
      sprint({
        id: "s2",
        label: "Sprint 2",
        issueCount: 5,
        unfinishedCount: 3,
        nextLabel: "Sprint 3",
      }),
      sprint({
        id: "s3",
        label: "Sprint 3",
        state: "upcoming",
        startsOn: "2026-12-21",
        endsOn: "2027-01-03",
      }),
    ],
  }),
  lane({
    teamId: "t2",
    teamKey: "WEB",
    teamName: "Web",
    zone: "Europe/Madrid",
    canManage: false,
    sprints: [
      sprint({ id: "w1", label: "Sprint 1", startsOn: "2026-12-14", endsOn: "2026-12-27" }),
    ],
  }),
  lane({ teamId: "t3", teamKey: "OPS", teamName: "Ops", sprints: [] }),
  lane({ teamId: "t4", teamKey: "DOC", teamName: "Docs", ready: false }),
];

function Harness(props: Partial<SprintCalendarProps> & { lanes?: CalendarLaneView[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <SprintCalendar
      lanes={LANES}
      selectedSprintId={selected}
      onSelect={setSelected}
      onClose={vi.fn()}
      onStart={vi.fn()}
      {...props}
    />
  );
}

const laneOf = (name: string) => screen.getByRole("group", { name });

describe("SprintCalendar", () => {
  it("draws one lane per team with its sprints as bars on the shared dates", () => {
    render(<Harness />);
    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining(["Core", "Web", "Ops", "Docs"]),
    );
    expect(
      within(laneOf("Core")).getByRole("button", { name: /^Sprint 2, 2026-12-07 to 2026-12-20/ }),
    ).toBeInTheDocument();
    expect(within(laneOf("Core")).getAllByRole("button")).toHaveLength(2);
    expect(within(laneOf("Web")).getAllByRole("button")).toHaveLength(1);
    expect(within(laneOf("Core")).getByText("CORE · America/Lima")).toBeInTheDocument();
  });

  it("marks today in each lane", () => {
    render(<Harness />);
    expect(
      within(laneOf("Core")).getByRole("img", { name: "Today, 2026-12-17" }),
    ).toBeInTheDocument();
    expect(
      within(laneOf("Ops")).getByRole("img", { name: "Today, 2026-12-17" }),
    ).toBeInTheDocument();
  });

  it("says No sprints planned for a team with none, not an empty lane", () => {
    render(<Harness />);
    expect(within(laneOf("Ops")).getByText("No sprints planned")).toBeInTheDocument();
    expect(within(laneOf("Core")).queryByText("No sprints planned")).toBeNull();
  });

  it("shows a loading state for a team whose sprints are not downloaded", () => {
    render(<Harness />);
    const status = within(laneOf("Docs")).getByRole("status");
    expect(status).toHaveTextContent("Loading Docs sprints");
    expect(within(laneOf("Docs")).queryByText("No sprints planned")).toBeNull();
  });

  it("opens a sprint's detail with its dates, state and counts", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByText("Pick a sprint to see its dates and close it.")).toBeInTheDocument();
    await user.click(within(laneOf("Core")).getByRole("button", { name: /^Sprint 2,/ }));
    const detail = screen.getByRole("region", { name: "Sprint detail" });
    expect(detail).toHaveTextContent("Core: Sprint 2");
    expect(detail).toHaveTextContent("2026-12-07 → 2026-12-20");
    expect(detail).toHaveTextContent("5 issues");
    expect(detail).toHaveTextContent("3 unfinished");
  });

  it("shows the selection the app gives it, as the panel's sprint rows do", () => {
    render(<Harness selectedSprintId="s3" onSelect={vi.fn()} />);
    expect(screen.getByRole("region", { name: "Sprint detail" })).toHaveTextContent(
      "Core: Sprint 3",
    );
  });

  it("asks before closing, with the count and the choice, and sends the carry choice", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(within(laneOf("Core")).getByRole("button", { name: /^Sprint 2,/ }));
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("3 unfinished issues leave Sprint 2");
    expect(within(dialog).getByRole("radio", { name: "Move them to Sprint 3" })).toBeChecked();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("radio", { name: "No sprint" }));
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    expect(onClose).toHaveBeenCalledWith("s2", "none");
  });

  it.each([
    [
      "the member stops leading the team",
      (l: CalendarLaneView[]) => l.map((x) => (x.teamId === "t1" ? { ...x, canManage: false } : x)),
    ],
    ["the team's scope is revoked", (l: CalendarLaneView[]) => l.filter((x) => x.teamId !== "t1")],
    [
      "the sprint is already closing",
      (l: CalendarLaneView[]) =>
        l.map((x) =>
          x.teamId === "t1"
            ? {
                ...x,
                sprints: x.sprints.map((p) =>
                  p.id === "s2" ? { ...p, state: "closing" as const } : p,
                ),
              }
            : x,
        ),
    ],
  ])("withdraws an open close dialog when %s", async (_why, change) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const props = { selectedSprintId: "s2", onSelect: vi.fn(), onClose, onStart: vi.fn() };
    const { rerender } = render(<SprintCalendar lanes={LANES} {...props} />);
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    await screen.findByRole("alertdialog");

    rerender(<SprintCalendar lanes={change(LANES)} {...props} />);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("cannot close a sprint that has not started", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(within(laneOf("Core")).getByRole("button", { name: /^Sprint 3,/ }));
    const close = screen.getByRole("button", { name: "Close sprint" });
    expect(close).toHaveAttribute("aria-disabled", "true");
    expect(close).toHaveAttribute("title", "A sprint can be closed once it has started");
    await user.click(close);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers no close, and says why, to someone who does not lead the team", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(within(laneOf("Web")).getByRole("button", { name: /^Sprint 1,/ }));
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
    expect(
      screen.getByText("Only team leads and admins close and start sprints."),
    ).toBeInTheDocument();
  });

  it("offers Start next now on a closed sprint, and moves the next sprint's first day", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const closed = lane({
      teamId: "t1",
      sprints: [
        sprint({
          id: "s2",
          label: "Sprint 2",
          state: "closed",
          endsOn: "2026-12-16",
          startNext: { id: "s3", label: "Sprint 3", startsOn: "2026-12-17" },
        }),
        sprint({
          id: "s3",
          label: "Sprint 3",
          state: "upcoming",
          startsOn: "2026-12-21",
          endsOn: "2027-01-03",
        }),
      ],
    });
    render(<Harness lanes={[closed]} onStart={onStart} />);
    await user.click(within(laneOf("Core")).getByRole("button", { name: /^Sprint 2,/ }));
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start Sprint 3 now" }));
    expect(onStart).toHaveBeenCalledWith("s3", "2026-12-17");
  });

  it("does not offer Start next now to a member who cannot manage the team", async () => {
    const user = userEvent.setup();
    const closed = lane({
      teamId: "t1",
      canManage: false,
      sprints: [
        sprint({
          id: "s2",
          label: "Sprint 2",
          state: "closed",
          startNext: { id: "s3", label: "Sprint 3", startsOn: "2026-12-17" },
        }),
      ],
    });
    render(<Harness lanes={[closed]} />);
    await user.click(within(laneOf("Core")).getByRole("button", { name: /^Sprint 2,/ }));
    expect(screen.queryByRole("button", { name: /Start Sprint 3 now/ })).toBeNull();
  });

  it("shows a refusal above the lanes", () => {
    render(<Harness error="Sprint dates overlap" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sprint dates overlap");
  });

  it("draws nothing for a workspace with no team", () => {
    render(<Harness lanes={[]} />);
    expect(screen.queryByRole("group")).toBeNull();
  });
});
