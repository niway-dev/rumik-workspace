import { describe, expect, it } from "vitest";
import { civilDateInZone } from "../days";
import { groupThisWeek, groupToday, leaseMinutesLeft, leasesFromRows } from "../day-groups";
import type { EvalContext, EvalIssue } from "../evaluate";
import type { StatusCategory } from "../filters";

const CATEGORY_BY_STATUS: Record<string, StatusCategory> = {
  backlog: "backlog",
  todo: "unstarted",
  doing: "started",
  review: "review",
  done: "completed",
  canceled: "canceled",
};

const ctxAt = (nowMs: number, zone: string, overrides: Partial<EvalContext> = {}): EvalContext => ({
  memberId: "me",
  today: civilDateInZone(nowMs, zone),
  weekStartsOn: 1,
  statusCategoryById: CATEGORY_BY_STATUS,
  leasesByIssue: new Map(),
  nowMs,
  ...overrides,
});

const issue = (id: string, fields: Partial<EvalIssue> = {}): EvalIssue => ({
  id,
  teamId: "t1",
  statusId: "todo",
  priority: 0,
  labelIds: [],
  assigneeMemberId: "me",
  ...fields,
});

const idsOf = (groups: { id: string; items: { id: string }[] }[]) =>
  Object.fromEntries(groups.map((group) => [group.id, group.items.map((item) => item.id)]));

// Wednesday 2026-12-09 in UTC.
const WED = Date.UTC(2026, 11, 9, 15, 0, 0);

describe("groupToday", () => {
  it("puts each issue in one group by the precedence of decision 5", () => {
    const rows = [
      issue("overdue", { dueDate: "2026-12-08" }),
      issue("due-today", { dueDate: "2026-12-09" }),
      // A started issue is Today even though it is due tomorrow: the precedence beats the date.
      issue("started-tomorrow", { statusId: "doing", dueDate: "2026-12-10" }),
      issue("in-review-no-date", { statusId: "review" }),
      issue("tomorrow", { dueDate: "2026-12-10" }),
      // A started issue that is overdue stays Overdue.
      issue("started-overdue", { statusId: "doing", dueDate: "2026-12-01" }),
      issue("later", { dueDate: "2026-12-20" }),
      issue("unstarted-no-date"),
    ];
    const groups = groupToday(rows, ctxAt(WED, "UTC"));
    expect(groups.map((group) => group.id)).toEqual(["overdue", "today", "tomorrow"]);
    const ids = idsOf(groups);
    expect(ids.overdue).toEqual(["started-overdue", "overdue"]);
    expect(new Set(ids.today)).toEqual(
      new Set(["due-today", "started-tomorrow", "in-review-no-date"]),
    );
    expect(ids.tomorrow).toEqual(["tomorrow"]);
  });

  it("hides completed, canceled, archived and other people's issues", () => {
    const rows = [
      issue("done", { statusId: "done", dueDate: "2026-12-09" }),
      issue("canceled", { statusId: "canceled", dueDate: "2026-12-09" }),
      issue("archived", { dueDate: "2026-12-09", archivedAt: 1 }),
      issue("theirs", { dueDate: "2026-12-09", assigneeMemberId: "someone" }),
      issue("unassigned", { dueDate: "2026-12-09", assigneeMemberId: null }),
      issue("mine", { dueDate: "2026-12-09" }),
    ];
    const groups = groupToday(rows, ctxAt(WED, "UTC"));
    expect(idsOf(groups)).toEqual({ overdue: [], today: ["mine"], tomorrow: [] });
  });

  it("matches nothing for 'me' while the member id is unknown", () => {
    const groups = groupToday([issue("a", { dueDate: "2026-12-09" })], {
      ...ctxAt(WED, "UTC"),
      memberId: null,
    });
    expect(groups.every((group) => group.items.length === 0)).toBe(true);
  });

  it("orders urgent first and no priority last inside a group, overdue by date first", () => {
    const rows = [
      issue("none", { dueDate: "2026-12-09", priority: 0 }),
      issue("low", { dueDate: "2026-12-09", priority: 4 }),
      issue("urgent", { dueDate: "2026-12-09", priority: 1 }),
      issue("late-urgent", { dueDate: "2026-12-07", priority: 1 }),
      issue("later-none", { dueDate: "2026-12-08", priority: 0 }),
    ];
    const groups = idsOf(groupToday(rows, ctxAt(WED, "UTC")));
    expect(groups.today).toEqual(["urgent", "low", "none"]);
    expect(groups.overdue).toEqual(["late-urgent", "later-none"]);
  });

  describe("at the day boundary (AC20)", () => {
    // 23:30 on 2026-12-09 in Lima (UTC-5) is 04:30 on 12-10 UTC; 00:30 on 12-10 in Lima is 05:30 UTC.
    const limaLate = Date.UTC(2026, 11, 10, 4, 30);
    const limaEarly = Date.UTC(2026, 11, 10, 5, 30);
    const rows = [issue("d9", { dueDate: "2026-12-09" }), issue("d10", { dueDate: "2026-12-10" })];

    it("Lima 23:30 still reads the 9th as today, not the UTC 10th", () => {
      const groups = idsOf(groupToday(rows, ctxAt(limaLate, "America/Lima")));
      expect(groups).toEqual({ overdue: [], today: ["d9"], tomorrow: ["d10"] });
    });

    it("Lima 00:30 moves the 9th to overdue", () => {
      const groups = idsOf(groupToday(rows, ctxAt(limaEarly, "America/Lima")));
      expect(groups).toEqual({ overdue: ["d9"], today: ["d10"], tomorrow: [] });
    });

    it("Tokyo (UTC+9) is already on the 10th at 15:00 UTC on the 9th", () => {
      const groups = idsOf(groupToday(rows, ctxAt(WED, "Asia/Tokyo")));
      expect(groups).toEqual({ overdue: ["d9"], today: ["d10"], tomorrow: [] });
    });

    it("a spring-forward day in a zone whose midnight does not exist still has one today", () => {
      // America/Sao_Paulo skipped 00:00 on 2018-11-04 (clocks went from 23:59 to 01:00).
      const before = Date.UTC(2018, 10, 4, 2, 30); // 23:30 on the 3rd, local
      const after = Date.UTC(2018, 10, 4, 3, 30); // 01:30 on the 4th, local
      const dst = [issue("d3", { dueDate: "2018-11-03" }), issue("d4", { dueDate: "2018-11-04" })];
      expect(idsOf(groupToday(dst, ctxAt(before, "America/Sao_Paulo")))).toEqual({
        overdue: [],
        today: ["d3"],
        tomorrow: ["d4"],
      });
      expect(idsOf(groupToday(dst, ctxAt(after, "America/Sao_Paulo")))).toEqual({
        overdue: ["d3"],
        today: ["d4"],
        tomorrow: [],
      });
    });
  });
});

describe("groupThisWeek", () => {
  // Wednesday 2026-12-09; the week is Monday 12-07 to Sunday 12-13.
  it("groups by day from today to the week's last day, with Overdue first", () => {
    const rows = [
      issue("overdue", { dueDate: "2026-12-07" }),
      issue("wed", { dueDate: "2026-12-09" }),
      issue("thu-started", { statusId: "doing", dueDate: "2026-12-10" }),
      issue("sun", { dueDate: "2026-12-13" }),
      issue("next-week", { dueDate: "2026-12-14" }),
    ];
    const groups = groupThisWeek(rows, ctxAt(WED, "UTC"));
    expect(groups.map((group) => group.id)).toEqual([
      "overdue",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
      "in-progress",
    ]);
    expect(idsOf(groups)).toEqual({
      overdue: ["overdue"],
      "2026-12-09": ["wed"],
      // AC18: an issue started and due Thursday sits under Thursday.
      "2026-12-10": ["thu-started"],
      "2026-12-11": [],
      "2026-12-12": [],
      "2026-12-13": ["sun"],
      "in-progress": [],
    });
  });

  it("lists started work with no date, or dated after the week, under 'In progress, no date this week'", () => {
    const rows = [
      issue("no-date", { statusId: "doing" }),
      issue("review-later", { statusId: "review", dueDate: "2026-12-20" }),
      issue("unstarted-later", { dueDate: "2026-12-20" }),
      issue("unstarted-no-date"),
    ];
    const groups = groupThisWeek(rows, ctxAt(WED, "UTC"));
    expect(idsOf(groups)["in-progress"]).toEqual(["no-date", "review-later"]);
    const hidden = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(hidden).not.toContain("unstarted-later");
    expect(hidden).not.toContain("unstarted-no-date");
  });

  it("starts the week on the member's week start (AC18)", () => {
    // Sunday start: Wednesday 12-09 is in the week Sunday 12-06 .. Saturday 12-12.
    const sunday = ctxAt(WED, "UTC", { weekStartsOn: 7 });
    const groups = groupThisWeek([issue("sun-13", { dueDate: "2026-12-13" })], sunday);
    expect(groups.map((group) => group.id).slice(-2)).toEqual(["2026-12-12", "in-progress"]);
    expect(idsOf(groups)["in-progress"]).toEqual([]);
    expect(groups.flatMap((group) => group.items)).toEqual([]);
  });

  it("on the week's last day only that day is drawn", () => {
    const sunday = Date.UTC(2026, 11, 13, 12, 0);
    const groups = groupThisWeek([issue("a", { dueDate: "2026-12-13" })], ctxAt(sunday, "UTC"));
    expect(groups.map((group) => group.id)).toEqual(["overdue", "2026-12-13", "in-progress"]);
  });

  it("labels each day group with its date", () => {
    const groups = groupThisWeek([], ctxAt(WED, "UTC"));
    const day = groups.find((group) => group.id === "2026-12-10");
    expect(day).toMatchObject({ kind: "day", date: "2026-12-10" });
  });
});

describe("leases", () => {
  it("leaseMinutesLeft rounds up and is null once expired", () => {
    expect(leaseMinutesLeft(WED + 14 * 60_000 + 1, WED)).toBe(15);
    expect(leaseMinutesLeft(WED + 60_000, WED)).toBe(1);
    expect(leaseMinutesLeft(WED, WED)).toBeNull();
    expect(leaseMinutesLeft(WED - 1, WED)).toBeNull();
  });

  it("leasesFromRows keeps unexpired holders and ignores rows without one", () => {
    const rows = [
      { issueId: "i1", holder: { agentName: "builder", expiresAt: WED + 1000, runUrl: "u" } },
      { issueId: "i2", holder: { agentName: "old", expiresAt: WED - 1 } },
      { issueId: "i3" },
      { issueId: "i4", holder: { agentName: 7, expiresAt: WED + 1000 } },
      { issueId: "i5", holder: null },
    ];
    const map = leasesFromRows(rows, WED);
    expect([...map.keys()]).toEqual(["i1"]);
    expect(map.get("i1")).toEqual({ agentName: "builder", expiresAt: WED + 1000, runUrl: "u" });
  });

  it("leasesFromRows is empty for no rows (before the agents server)", () => {
    expect(leasesFromRows([], WED).size).toBe(0);
  });
});
