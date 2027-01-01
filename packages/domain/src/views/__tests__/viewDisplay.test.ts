import { describe, expect, it } from "vitest";
import {
  TEAM_SCREEN_PRESET_IDS,
  filtersEqual,
  groupViewItems,
  isTeamOnlyFilter,
  parseViewParam,
  presetOf,
  resolveSelection,
  setFilterValues,
  viewAppliesToTeam,
  viewParamOf,
  withEmptyStatusGroups,
} from "../view-display";
import type { GroupNames, ViewGroupItem } from "../view-display";

const names: GroupNames = {
  statuses: [
    { id: "s-todo", name: "Todo", category: "unstarted", position: 2 },
    { id: "s-doing", name: "In Progress", category: "started", position: 3 },
    { id: "s-done", name: "Done", category: "completed", position: 5 },
    { id: "s-back", name: "Backlog", category: "backlog", position: 1 },
  ],
  members: new Map([
    ["m-ana", "Ana"],
    ["m-ben", "Ben"],
  ]),
  projects: new Map([["p-1", "Launch"]]),
};

const item = (id: string, over: Partial<ViewGroupItem> = {}): ViewGroupItem => ({
  id,
  statusId: "s-todo",
  priority: 0,
  sortKey: id,
  ...over,
});

describe("groupViewItems", () => {
  it("groups by status in category order, dropping empty groups", () => {
    const groups = groupViewItems(
      [
        item("a", { statusId: "s-done" }),
        item("b", { statusId: "s-todo" }),
        item("c", { statusId: "s-doing" }),
      ],
      { groupBy: "status", orderBy: "manual" },
      names,
    );
    expect(groups.map((group) => group.label)).toEqual(["In Progress", "Todo", "Done"]);
    expect(groups[0]?.category).toBe("started");
  });

  it("puts an unknown status last under Unknown", () => {
    const groups = groupViewItems(
      [item("a", { statusId: "gone" }), item("b")],
      { groupBy: "status", orderBy: "manual" },
      names,
    );
    expect(groups.map((group) => group.label)).toEqual(["Todo", "Unknown"]);
    expect(groups.map((group) => group.missing)).toEqual([undefined, true]);
  });

  it("groups by priority, urgent first and no priority last", () => {
    const groups = groupViewItems(
      [item("a", { priority: 0 }), item("b", { priority: 2 }), item("c", { priority: 1 })],
      { groupBy: "priority", orderBy: "manual" },
      names,
    );
    expect(groups.map((group) => group.label)).toEqual(["Urgent", "High", "No priority"]);
  });

  it("groups by assignee by name, unassigned last, and names a departed member", () => {
    const groups = groupViewItems(
      [
        item("a", { assigneeMemberId: "m-ben" }),
        item("b"),
        item("c", { assigneeMemberId: "m-ana" }),
        item("d", { assigneeMemberId: "m-old" }),
      ],
      { groupBy: "assignee", orderBy: "manual" },
      names,
    );
    expect(groups.map((group) => group.label)).toEqual([
      "Ana",
      "Ben",
      "Former member",
      "Unassigned",
    ]);
  });

  it("groups by project, no project last", () => {
    const groups = groupViewItems(
      [item("a"), item("b", { projectId: "p-1" })],
      { groupBy: "project", orderBy: "manual" },
      names,
    );
    expect(groups.map((group) => group.label)).toEqual(["Launch", "No project"]);
  });

  it("returns one group for none, and nothing for no items", () => {
    expect(groupViewItems([item("a")], { groupBy: "none", orderBy: "manual" }, names)).toHaveLength(
      1,
    );
    expect(groupViewItems([], { groupBy: "none", orderBy: "manual" }, names)).toEqual([]);
  });

  it("orders manual by sort key, then id", () => {
    const [group] = groupViewItems(
      [item("b", { sortKey: "a1" }), item("a", { sortKey: "a1" }), item("c", { sortKey: "a0" })],
      { groupBy: "none", orderBy: "manual" },
      names,
    );
    expect(group?.items.map((row) => row.id)).toEqual(["c", "a", "b"]);
  });

  it("keeps the given order for rows with no sort key (private draft creates)", () => {
    const [group] = groupViewItems(
      [item("zzz", { sortKey: "" }), item("aaa", { sortKey: "" }), item("live", { sortKey: "a0" })],
      { groupBy: "none", orderBy: "manual" },
      names,
    );
    expect(group?.items.map((row) => row.id)).toEqual(["zzz", "aaa", "live"]);
  });

  it("orders by priority with no priority last", () => {
    const [group] = groupViewItems(
      [item("a", { priority: 0 }), item("b", { priority: 3 }), item("c", { priority: 1 })],
      { groupBy: "none", orderBy: "priority" },
      names,
    );
    expect(group?.items.map((row) => row.id)).toEqual(["c", "b", "a"]);
  });

  it("orders by due date with no date last", () => {
    const [group] = groupViewItems(
      [item("a"), item("b", { dueDate: "2026-12-20" }), item("c", { dueDate: "2026-12-14" })],
      { groupBy: "none", orderBy: "dueDate" },
      names,
    );
    expect(group?.items.map((row) => row.id)).toEqual(["c", "b", "a"]);
  });

  it("orders by updatedAt and createdAt, newest first", () => {
    const rows = [
      item("a", { updatedAt: 1, createdAt: 30 }),
      item("b", { updatedAt: 3, createdAt: 10 }),
      item("c", { updatedAt: 2, createdAt: 20 }),
    ];
    const updated = groupViewItems(rows, { groupBy: "none", orderBy: "updatedAt" }, names);
    expect(updated[0]?.items.map((row) => row.id)).toEqual(["b", "c", "a"]);
    const created = groupViewItems(rows, { groupBy: "none", orderBy: "createdAt" }, names);
    expect(created[0]?.items.map((row) => row.id)).toEqual(["a", "c", "b"]);
  });

  it("does not mutate its input", () => {
    const rows = [item("b", { sortKey: "b" }), item("a", { sortKey: "a" })];
    groupViewItems(rows, { groupBy: "none", orderBy: "manual" }, names);
    expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
  });
});

describe("withEmptyStatusGroups", () => {
  const grouped = (groupBy: "status" | "priority", items: ViewGroupItem[]) =>
    withEmptyStatusGroups(
      groupViewItems(items, { groupBy, orderBy: "manual" }, names),
      names.statuses,
    );

  it("adds the statuses with no row in their place, and keeps a status that is gone last", () => {
    const groups = grouped("status", [
      item("a", { statusId: "s-todo" }),
      item("b", { statusId: "s-gone" }),
    ]);
    expect(groups.map((group) => [group.key, group.items.length])).toEqual([
      ["status:s-doing", 0],
      ["status:s-todo", 1],
      ["status:s-back", 0],
      ["status:s-done", 0],
      ["status:s-gone", 1],
    ]);
  });

  it("adds nothing to another grouping or to a view with no rows", () => {
    expect(grouped("priority", [item("a")])).toHaveLength(1);
    expect(grouped("status", [])).toEqual([]);
  });
});

describe("presetOf", () => {
  it("builds the team presets with their team and My active work without one", () => {
    expect(presetOf("active", "T")?.filters.teams).toEqual(["T"]);
    expect(presetOf("my-active-work")?.filters.assignee).toEqual(["me"]);
  });

  it("is null for a team preset without a team and for the day views", () => {
    expect(presetOf("active")).toBeNull();
    expect(presetOf("today")).toBeNull();
    expect(presetOf("this-week")).toBeNull();
  });

  it("offers the four team presets and My active work on a team screen", () => {
    expect(TEAM_SCREEN_PRESET_IDS).toEqual([
      "all-issues",
      "active",
      "needs-attention",
      "agent-leases",
      "my-active-work",
    ]);
  });
});

describe("view parameter", () => {
  it("round-trips a preset id and a view id", () => {
    expect(parseViewParam("active")).toEqual({ kind: "preset", id: "active" });
    expect(parseViewParam("abc-123")).toEqual({ kind: "view", id: "abc-123" });
    expect(viewParamOf({ kind: "preset", id: "active" })).toBe("active");
    expect(viewParamOf({ kind: "view", id: "abc-123" })).toBe("abc-123");
  });

  it("reads nothing from an empty or missing value", () => {
    expect(parseViewParam("")).toBeNull();
    expect(parseViewParam(null)).toBeNull();
    expect(parseViewParam(undefined)).toBeNull();
  });
});

describe("resolveSelection", () => {
  const known = new Set(["v1"]);

  it("takes the first candidate that can open, in order (AC13)", () => {
    expect(resolveSelection(["v1", "active"], known)).toEqual({ kind: "view", id: "v1" });
    expect(resolveSelection([null, "active"], known)).toEqual({ kind: "preset", id: "active" });
  });

  it("skips a view that is missing or unreadable, then falls back to All issues", () => {
    expect(resolveSelection(["gone", "v1"], known)).toEqual({ kind: "view", id: "v1" });
    expect(resolveSelection(["gone", undefined], known)).toEqual({
      kind: "preset",
      id: "all-issues",
    });
  });

  it("skips the day presets, which are their own screens", () => {
    expect(resolveSelection(["today"], known)).toEqual({ kind: "preset", id: "all-issues" });
  });

  it("uses the team default after explicit candidates and before All issues", () => {
    expect(resolveSelection(["active"], known, "v1")).toEqual({ kind: "preset", id: "active" });
    expect(resolveSelection([null], known, "v1")).toEqual({ kind: "view", id: "v1" });
    expect(resolveSelection(["gone"], known, "active")).toEqual({
      kind: "preset",
      id: "active",
    });
    expect(resolveSelection([null], known, "archived")).toEqual({
      kind: "preset",
      id: "all-issues",
    });
  });
});

describe("filters helpers", () => {
  it("compares filters regardless of key order", () => {
    expect(
      filtersEqual({ v: 1, teams: ["T"], priority: [1] }, { priority: [1], teams: ["T"], v: 1 }),
    ).toBe(true);
    expect(filtersEqual({ v: 1, priority: [1] }, { v: 1, priority: [2] })).toBe(false);
    expect(filtersEqual({ v: 1, priority: [1, 2] }, { v: 1, priority: [2, 1] })).toBe(true);
  });

  it("sets a field and removes it when cleared, never leaving an empty array", () => {
    const base = { v: 1 as const, teams: ["T"] };
    expect(setFilterValues(base, "priority", [1, 2])).toEqual({ ...base, priority: [1, 2] });
    expect(setFilterValues({ ...base, priority: [1] }, "priority", [])).toEqual(base);
  });

  it("knows a team-only filter", () => {
    expect(isTeamOnlyFilter({ v: 1, teams: ["T"] })).toBe(true);
    expect(isTeamOnlyFilter({ v: 1 })).toBe(true);
    expect(isTeamOnlyFilter({ v: 1, teams: ["T"], priority: [1] })).toBe(false);
  });

  it("lists a view on a team when it names that team or none", () => {
    expect(viewAppliesToTeam({ v: 1, teams: ["T"] }, "T")).toBe(true);
    expect(viewAppliesToTeam({ v: 1 }, "T")).toBe(true);
    expect(viewAppliesToTeam({ v: 1, teams: ["U"] }, "T")).toBe(false);
  });
});
