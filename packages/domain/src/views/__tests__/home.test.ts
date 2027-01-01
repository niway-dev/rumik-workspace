import { describe, expect, it } from "vitest";
import {
  compareTodayOrder,
  isTodayIssue,
  isUnassignedIssue,
  isUpdatedIssue,
  orderInbox,
  pickPrimarySprint,
  selectToday,
  selectUnassigned,
  selectUpdated,
} from "../home";
import type { HomeRuleContext, HomeRuleIssue } from "../home";
import type { StatusCategory } from "../filters";

const CATEGORY_BY_STATUS: Record<string, StatusCategory> = {
  todo: "unstarted",
  doing: "started",
  review: "review",
  done: "completed",
  canceled: "canceled",
  backlog: "backlog",
};

const ctx = (overrides: Partial<HomeRuleContext> = {}): HomeRuleContext => ({
  memberId: "me",
  today: "2026-12-16",
  zone: "UTC",
  teamIds: new Set(["t1"]),
  statusCategoryById: CATEGORY_BY_STATUS,
  runningSprintIds: new Set(["sp1"]),
  ...overrides,
});

const issue = (id: string, fields: Partial<HomeRuleIssue> = {}): HomeRuleIssue => ({
  id,
  teamId: "t1",
  statusId: "todo",
  priority: 0,
  assigneeMemberId: "me",
  ...fields,
});

describe("Home Today rule", () => {
  const c = ctx();

  it("keeps my open issues in a running sprint, due today or earlier, or taken today", () => {
    const takenToday = Date.UTC(2026, 11, 16, 12, 0, 0);
    expect(isTodayIssue(issue("sprint", { sprintId: "sp1" }), c)).toBe(true);
    expect(isTodayIssue(issue("due-today", { dueDate: "2026-12-16" }), c)).toBe(true);
    expect(isTodayIssue(issue("overdue", { dueDate: "2026-12-01" }), c)).toBe(true);
    expect(isTodayIssue(issue("taken", { takenAt: takenToday }), c)).toBe(true);
  });

  it("drops unassigned, others', closed, archived, later due and old taken issues", () => {
    const takenYesterday = Date.UTC(2026, 11, 15, 12, 0, 0);
    expect(isTodayIssue(issue("no-date"), c)).toBe(false);
    expect(isTodayIssue(issue("later", { dueDate: "2026-12-17" }), c)).toBe(false);
    expect(isTodayIssue(issue("other", { assigneeMemberId: "n" }), c)).toBe(false);
    expect(isTodayIssue(issue("unassigned", { assigneeMemberId: null }), c)).toBe(false);
    expect(isTodayIssue(issue("backlog-sprint", { sprintId: "sp1", statusId: "backlog" }), c)).toBe(
      true,
    );
    expect(isTodayIssue(issue("done", { sprintId: "sp1", statusId: "done" }), c)).toBe(false);
    expect(
      isTodayIssue(issue("canceled", { dueDate: "2026-12-16", statusId: "canceled" }), c),
    ).toBe(false);
    expect(isTodayIssue(issue("archived", { dueDate: "2026-12-16", archivedAt: 1 }), c)).toBe(
      false,
    );
    expect(isTodayIssue(issue("old-taken", { takenAt: takenYesterday }), c)).toBe(false);
    expect(isTodayIssue(issue("upcoming-sprint", { sprintId: "sp2" }), c)).toBe(false);
  });

  it("orders due date first (undated last), then priority (none last), then id", () => {
    const rows = [
      issue("z-undated-none", { sprintId: "sp1" }),
      issue("a-undated-high", { sprintId: "sp1", priority: 1 }),
      issue("m-later-low", { sprintId: "sp1", dueDate: "2026-12-20", priority: 4 }),
      issue("b-today-none", { dueDate: "2026-12-16" }),
      issue("c-today-medium", { dueDate: "2026-12-16", priority: 3 }),
      issue("d-today-urgent", { dueDate: "2026-12-16", priority: 1 }),
      issue("e-today-urgent-tie", { dueDate: "2026-12-16", priority: 1 }),
      issue("f-overdue-none", { dueDate: "2026-12-01" }),
      issue("g-later-high", { sprintId: "sp1", dueDate: "2026-12-20", priority: 1 }),
    ];
    expect(selectToday(rows, c).map((row) => row.id)).toEqual([
      "f-overdue-none",
      "d-today-urgent",
      "e-today-urgent-tie",
      "c-today-medium",
      "b-today-none",
      "g-later-high",
      "m-later-low",
      "a-undated-high",
      "z-undated-none",
    ]);
    expect([...rows].sort(compareTodayOrder).map((row) => row.id)).toEqual(
      selectToday(rows, c).map((row) => row.id),
    );
  });

  it("handles several running sprints and a team with no sprint", () => {
    const several = ctx({
      teamIds: new Set(["t1", "t2", "t3"]),
      runningSprintIds: new Set(["sp1", "sp2"]),
    });
    const rows = [
      issue("t1-sprint", { sprintId: "sp1" }),
      issue("t2-sprint", { teamId: "t2", sprintId: "sp2" }),
      issue("t3-no-sprint", { teamId: "t3", dueDate: "2026-12-16" }),
      issue("t3-waiting", { teamId: "t3" }),
    ];
    expect(selectToday(rows, several).map((row) => row.id)).toEqual([
      "t3-no-sprint",
      "t1-sprint",
      "t2-sprint",
    ]);
  });

  it("reads taken today in the member's time zone, not UTC", () => {
    const zone = "America/Los_Angeles";
    // 06:30 UTC on Dec 17 is 22:30 on Dec 16 in Los Angeles.
    const today = ctx({ zone, today: "2026-12-16", runningSprintIds: new Set() });
    expect(isTodayIssue(issue("late", { takenAt: Date.UTC(2026, 11, 17, 6, 30) }), today)).toBe(
      true,
    );
    // 09:00 UTC on Dec 17 is 01:00 on Dec 17 in Los Angeles: it is the next day there.
    expect(
      isTodayIssue(issue("after-midnight", { takenAt: Date.UTC(2026, 11, 17, 9, 0) }), today),
    ).toBe(false);
    // 02:00 UTC on Dec 16 is still Dec 15 in Los Angeles, so it is not today in the member's zone.
    expect(
      isTodayIssue(issue("before-midnight", { takenAt: Date.UTC(2026, 11, 16, 2, 0) }), today),
    ).toBe(false);
  });
});

describe("Home Unassigned rule", () => {
  it("keeps unstarted issues with no assignee of my teams, and drops the rest", () => {
    const c = ctx();
    expect(isUnassignedIssue(issue("open", { assigneeMemberId: null }), c)).toBe(true);
    expect(isUnassignedIssue(issue("absent", { assigneeMemberId: undefined }), c)).toBe(true);
    expect(isUnassignedIssue(issue("mine"), c)).toBe(false);
    expect(
      isUnassignedIssue(issue("backlog", { assigneeMemberId: null, statusId: "backlog" }), c),
    ).toBe(false);
    expect(
      isUnassignedIssue(issue("doing", { assigneeMemberId: null, statusId: "doing" }), c),
    ).toBe(false);
    expect(
      isUnassignedIssue(issue("other-team", { assigneeMemberId: null, teamId: "t2" }), c),
    ).toBe(false);
    expect(isUnassignedIssue(issue("archived", { assigneeMemberId: null, archivedAt: 1 }), c)).toBe(
      false,
    );
  });

  it("orders priority (none last), then oldest createdAt, then id", () => {
    const c = ctx();
    const rows = [
      issue("no-priority-old", { assigneeMemberId: null, createdAt: 1 }),
      issue("high-new", { assigneeMemberId: null, priority: 1, createdAt: 30 }),
      issue("high-old", { assigneeMemberId: null, priority: 1, createdAt: 10 }),
      issue("low-old", { assigneeMemberId: null, priority: 4, createdAt: 5 }),
      issue("low-new", { assigneeMemberId: null, priority: 4, createdAt: 20 }),
    ];
    expect(selectUnassigned(rows, c).items.map((row) => row.id)).toEqual([
      "high-old",
      "high-new",
      "low-old",
      "low-new",
      "no-priority-old",
    ]);
  });

  it("bounds the rows but keeps the real total and treats no teams as empty", () => {
    const c = ctx();
    const rows = Array.from({ length: 30 }, (_, index) =>
      issue(`u${index}`, { assigneeMemberId: null, createdAt: index }),
    );
    const cut = selectUnassigned(rows, c, 12);
    expect(cut.items).toHaveLength(12);
    expect(cut.total).toBe(30);
    expect(cut.items[0]?.createdAt).toBe(0);
    expect(cut.items[11]?.createdAt).toBe(11);
    expect(selectUnassigned(rows, ctx({ teamIds: new Set() }), 12)).toEqual({
      items: [],
      total: 0,
    });
  });
});

describe("Home Updated rule", () => {
  it("keeps rows updated by others, agents, integrations and rows without updatedBy", () => {
    const c = ctx();
    expect(isUpdatedIssue(issue("by-other", { updatedBy: { kind: "member", id: "n" } }), c)).toBe(
      true,
    );
    expect(isUpdatedIssue(issue("by-agent", { updatedBy: { kind: "agent", id: "a1" } }), c)).toBe(
      true,
    );
    expect(
      isUpdatedIssue(issue("by-github", { updatedBy: { kind: "integration", id: "github" } }), c),
    ).toBe(true);
    expect(isUpdatedIssue(issue("no-actor"), c)).toBe(true);
    expect(isUpdatedIssue(issue("by-me", { updatedBy: { kind: "member", id: "me" } }), c)).toBe(
      false,
    );
    expect(
      isUpdatedIssue(
        issue("other-team", { teamId: "t2", updatedBy: { kind: "member", id: "n" } }),
        c,
      ),
    ).toBe(false);
    expect(
      isUpdatedIssue(
        issue("archived", { updatedBy: { kind: "member", id: "n" }, archivedAt: 1 }),
        c,
      ),
    ).toBe(false);
  });

  it("counts an agent-created issue updated on behalf of me as not me, and orders newest first", () => {
    const c = ctx();
    const rows = [
      issue("a", { updatedAt: 10, updatedBy: { kind: "agent", id: "agent-1" } }),
      issue("b", { updatedAt: 30, updatedBy: { kind: "member", id: "n" } }),
      issue("c", { updatedAt: 20, updatedBy: undefined }),
      issue("mine", { updatedAt: 40, updatedBy: { kind: "member", id: "me" } }),
    ];
    expect(selectUpdated(rows, c).items.map((row) => row.id)).toEqual(["b", "c", "a"]);
  });

  it("bounds the rows but keeps the real total and treats no teams as empty", () => {
    const c = ctx();
    const rows = Array.from({ length: 25 }, (_, index) =>
      issue(`r${index}`, { updatedAt: 100 - index, updatedBy: { kind: "member", id: "n" } }),
    );
    const cut = selectUpdated(rows, c, 12);
    expect(cut.items).toHaveLength(12);
    expect(cut.items[0]?.id).toBe("r0");
    expect(cut.items[11]?.id).toBe("r11");
    expect(cut.total).toBe(25);
    expect(selectUpdated(rows, ctx({ teamIds: new Set() }), 12)).toEqual({
      items: [],
      total: 0,
    });
  });
});

describe("Home Inbox order", () => {
  it("puts unread first, then newest, with the id breaking a tie", () => {
    const rows = [
      { id: "read-new", createdAt: 30, readAt: 40 },
      { id: "unread-old", createdAt: 10, readAt: null },
      { id: "unread-new", createdAt: 20, readAt: undefined },
      { id: "unread-tie-b", createdAt: 20, readAt: null },
      { id: "read-old", createdAt: 5, readAt: 6 },
    ];
    expect(orderInbox(rows).map((row) => row.id)).toEqual([
      "unread-new",
      "unread-tie-b",
      "unread-old",
      "read-new",
      "read-old",
    ]);
  });
});

describe("pickPrimarySprint", () => {
  const sprint = (id: string, teamId: string, endsOn: string) => ({ id, teamId, endsOn });

  it("picks the team with most of my Today issues, then the soonest end, then id", () => {
    const running = [
      sprint("sp-a", "t1", "2026-12-27"),
      sprint("sp-b", "t2", "2026-12-20"),
      sprint("sp-c", "t3", "2026-12-20"),
    ];
    const todayIssues = [
      { teamId: "t1" },
      { teamId: "t2" },
      { teamId: "t2" },
      { teamId: "t3" },
      { teamId: "t3" },
    ];
    expect(pickPrimarySprint(running, todayIssues)?.id).toBe("sp-b");
    expect(
      pickPrimarySprint(running, [
        { teamId: "t3" },
        { teamId: "t2" },
        { teamId: "t2" },
        { teamId: "t3" },
      ])?.id,
    ).toBe("sp-b");
    // Both t2 and t3 have 0 Today issues: soonest end, then id.
    expect(pickPrimarySprint([...running].reverse(), [])?.id).toBe("sp-b");
  });

  it("returns null when no sprint is running", () => {
    expect(pickPrimarySprint([], [{ teamId: "t1" }])).toBeNull();
  });
});
