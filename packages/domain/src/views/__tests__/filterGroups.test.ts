import { describe, expect, it } from "vitest";
import { applyFilterGroup, filterGroupsOf, type FilterOptions } from "../filter-groups";

const options: FilterOptions = {
  statuses: [
    { id: "s1", name: "Todo" },
    { id: "s2", name: "Doing" },
  ],
  members: [{ id: "m1", name: "Ana" }],
  labels: [{ id: "l1", name: "bug" }],
  projects: [{ id: "p1", name: "Launch" }],
};

describe("filter groups", () => {
  it("lists the v1 fields in a fixed order with the selection of each", () => {
    const groups = filterGroupsOf({ v: 1, priority: [1, 2], assignee: ["me"] }, options);
    expect(groups.map((group) => group.field)).toEqual([
      "statusCategory",
      "statusIds",
      "assignee",
      "priority",
      "labels",
      "project",
      "due",
      "lease",
    ]);
    expect(groups.find((group) => group.field === "priority")?.selected).toEqual(["1", "2"]);
    expect(groups.find((group) => group.field === "assignee")?.selected).toEqual(["me"]);
  });

  it("offers me and unassigned before the members, and no project before the projects", () => {
    const groups = filterGroupsOf({ v: 1 }, options);
    expect(groups.find((group) => group.field === "assignee")?.options.map((o) => o.value)).toEqual(
      ["me", "none", "m1"],
    );
    expect(groups.find((group) => group.field === "project")?.options[0]).toEqual({
      value: "none",
      label: "No project",
    });
  });

  it("keeps a selected id that is no longer an option, so the member can clear it", () => {
    const groups = filterGroupsOf({ v: 1, labels: ["gone"] }, options);
    const labels = groups.find((group) => group.field === "labels");
    expect(labels?.options.map((o) => o.value)).toContain("gone");
  });

  it("passes each status's category and each label's color on as glyph hints", () => {
    const groups = filterGroupsOf(
      { v: 1 },
      {
        ...options,
        statuses: [{ id: "s1", name: "Todo", category: "unstarted" }],
        labels: [{ id: "l1", name: "bug", color: "#ff0000" }],
      },
    );
    expect(groups.find((group) => group.field === "statusIds")?.options[0]).toEqual({
      value: "s1",
      label: "Todo",
      category: "unstarted",
    });
    expect(groups.find((group) => group.field === "labels")?.options[0]?.color).toBe("#ff0000");
    expect(
      groups.find((group) => group.field === "statusCategory")?.options.map((o) => o.category),
    ).toEqual(["backlog", "unstarted", "started", "review", "completed", "canceled"]);
  });

  it("writes priorities as numbers and removes a field that is emptied", () => {
    const next = applyFilterGroup({ v: 1, teams: ["T"] }, "priority", ["1", "3"]);
    expect(next).toEqual({ v: 1, teams: ["T"], priority: [1, 3] });
    expect(applyFilterGroup(next, "priority", [])).toEqual({ v: 1, teams: ["T"] });
  });
});
