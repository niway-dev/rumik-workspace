import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { currentSprint, toCalendarSprints, toSprintItems } from "../sprints";

const row = (id: string, data: Record<string, unknown>): LocalRow =>
  ({ id, scopeKey: "team:t1", data }) as unknown as LocalRow;

const sprint = (id: string, number: number, startsOn: string, endsOn: string, extra = {}) =>
  row(id, { teamId: "t1", number, startsOn, endsOn, ...extra });

describe("toSprintItems", () => {
  const rows = [
    sprint("s1", 1, "2026-11-23", "2026-12-06", { closedAt: 5 }),
    sprint("s3", 3, "2026-12-21", "2026-12-27"),
    sprint("s2", 2, "2026-12-07", "2026-12-20", { name: "Hardening" }),
    sprint("gone", 4, "2027-01-01", "2027-01-07", { archivedAt: 9 }),
  ];

  it("orders open sprints by start, then closed ones, and drops archived ones", () => {
    const items = toSprintItems(rows, [], "2026-12-10");
    expect(items.map((item) => item.id)).toEqual(["s2", "s3", "s1"]);
  });

  it("derives label, state and open flag at the team's date", () => {
    const [s2, s3, s1] = toSprintItems(rows, [], "2026-12-10");
    expect(s2).toMatchObject({ label: "Sprint 2: Hardening", state: "active", open: true });
    expect(s3).toMatchObject({ label: "Sprint 3", state: "upcoming", open: true });
    expect(s1).toMatchObject({ state: "closed", open: false });
    expect(toSprintItems(rows, [], "2026-12-22")[0]).toMatchObject({ id: "s2", state: "ended" });
  });

  it("names the open sprint a rollover would go to", () => {
    const items = toSprintItems(rows, [], "2026-12-10");
    expect(items.find((item) => item.id === "s2")?.nextLabel).toBe("Sprint 3");
    expect(items.find((item) => item.id === "s3")?.nextLabel).toBeNull();
  });

  it("counts live issues per sprint", () => {
    const issues = [
      row("i1", { sprintId: "s2" }),
      row("i2", { sprintId: "s2" }),
      row("i3", { sprintId: "s2", archivedAt: 1 }),
      row("i4", { sprintId: "s3" }),
      row("i5", {}),
    ];
    const items = toSprintItems(rows, issues, "2026-12-10");
    expect(items.find((item) => item.id === "s2")?.issueCount).toBe(2);
    expect(items.find((item) => item.id === "s3")?.issueCount).toBe(1);
  });
});

describe("toCalendarSprints", () => {
  it("projects non-archived items to the calendar band shape", () => {
    const items = toSprintItems(
      [
        sprint("s1", 1, "2026-11-23", "2026-12-06", { closedAt: 5 }),
        sprint("s2", 2, "2026-12-07", "2026-12-20", { name: "Hardening" }),
        sprint("gone", 3, "2026-12-21", "2026-12-27", { archivedAt: 9 }),
      ],
      [],
      "2026-12-10",
    );
    expect(toCalendarSprints(items)).toEqual([
      {
        id: "s2",
        label: "Sprint 2: Hardening",
        startsOn: "2026-12-07",
        endsOn: "2026-12-20",
        state: "active",
      },
      {
        id: "s1",
        label: "Sprint 1",
        startsOn: "2026-11-23",
        endsOn: "2026-12-06",
        state: "closed",
      },
    ]);
  });
});

describe("unfinished issues", () => {
  const rows = [sprint("s2", 2, "2026-12-07", "2026-12-20")];
  const statuses = [
    row("todo", { category: "unstarted" }),
    row("doing", { category: "started" }),
    row("done", { category: "completed" }),
    row("nope", { category: "canceled" }),
  ];
  const issue = (id: string, statusId: string, extra = {}) =>
    row(id, { sprintId: "s2", statusId, ...extra });

  it("counts the live issues that are not completed or canceled", () => {
    const issues = [
      issue("i1", "todo"),
      issue("i2", "doing"),
      issue("i3", "done"),
      issue("i4", "nope"),
      issue("i5", "todo", { archivedAt: 1 }),
      issue("i6", "todo", { sprintId: "other" }),
    ];
    const [item] = toSprintItems(rows, issues, "2026-12-10", statuses);
    expect(item).toMatchObject({ issueCount: 4, unfinishedCount: 2 });
  });

  it("counts an issue whose status is not on the device yet as unfinished, as the server does", () => {
    const [item] = toSprintItems(
      rows,
      [issue("i1", "ghost"), issue("i2", "done")],
      "2026-12-10",
      statuses,
    );
    expect(item).toMatchObject({ issueCount: 2, unfinishedCount: 1 });
    expect(toSprintItems(rows, [issue("i1", "done")], "2026-12-10")[0]?.unfinishedCount).toBe(1);
  });
});

describe("currentSprint", () => {
  const rows = [
    sprint("s1", 1, "2026-11-23", "2026-12-06", { closedAt: 5 }),
    sprint("s2", 2, "2026-12-07", "2026-12-20"),
    sprint("s3", 3, "2026-12-21", "2026-12-27"),
  ];

  it("is the open sprint whose dates include today", () => {
    expect(currentSprint(toSprintItems(rows, [], "2026-12-10"))?.id).toBe("s2");
    expect(currentSprint(toSprintItems(rows, [], "2026-12-21"))?.id).toBe("s3");
  });

  it("is none when no sprint is running: ended, upcoming and closed ones are not current", () => {
    expect(currentSprint(toSprintItems(rows, [], "2026-12-30"))).toBeUndefined();
    expect(currentSprint(toSprintItems(rows, [], "2026-11-01"))).toBeUndefined();
    expect(currentSprint([])).toBeUndefined();
  });
});

describe("startNext", () => {
  const closedEarly = sprint("s1", 1, "2026-12-07", "2026-12-16", { closedAt: 5 });
  const upcoming = sprint("s2", 2, "2026-12-21", "2027-01-03");

  it("offers the next sprint once the close finished, from today", () => {
    const items = toSprintItems([closedEarly, upcoming], [], "2026-12-17");
    expect(items.find((item) => item.id === "s1")?.startNext).toEqual({
      id: "s2",
      label: "Sprint 2",
      startsOn: "2026-12-17",
    });
  });

  it("starts tomorrow when the closed sprint started and ended today", () => {
    const sameDay = sprint("s1", 1, "2026-12-17", "2026-12-17", { closedAt: 5 });
    const items = toSprintItems([sameDay, upcoming], [], "2026-12-17");
    expect(items.find((item) => item.id === "s1")?.startNext?.startsOn).toBe("2026-12-18");
  });

  it("offers nothing while the close is still running", () => {
    const closing = sprint("s1", 1, "2026-12-07", "2026-12-16", { closingAt: 5 });
    const items = toSprintItems([closing, upcoming], [], "2026-12-17");
    expect(items.find((item) => item.id === "s1")?.startNext).toBeNull();
  });

  it("offers nothing once the next sprint has started or has no room", () => {
    const started = sprint("s2", 2, "2026-12-17", "2027-01-03");
    expect(
      toSprintItems([closedEarly, started], [], "2026-12-17").find((item) => item.id === "s1")
        ?.startNext,
    ).toBeNull();
  });

  it("is offered by the sprint right before the next one, not by an older closed one", () => {
    const older = sprint("s0", 0, "2026-11-23", "2026-12-06", { closedAt: 3 });
    const items = toSprintItems([older, closedEarly, upcoming], [], "2026-12-17");
    expect(items.find((item) => item.id === "s0")?.startNext).toBeNull();
    expect(items.find((item) => item.id === "s1")?.startNext).not.toBeNull();
  });
});
