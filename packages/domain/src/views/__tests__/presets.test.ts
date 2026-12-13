import { describe, expect, it } from "vitest";
import { viewDisplaySchema, viewFiltersV1Schema } from "../filters";
import {
  activePreset,
  agentLeasesPreset,
  allIssuesPreset,
  myActiveWorkPreset,
  needsAttentionPreset,
  thisWeekBasePreset,
  todayBasePreset,
} from "../presets";
import { PRESET_IDS } from "../refs";

describe("preset builders", () => {
  it("allIssuesPreset", () => {
    expect(allIssuesPreset("T")).toEqual({
      filters: { v: 1, teams: ["T"] },
      display: { layout: "board", groupBy: "status", orderBy: "manual" },
    });
  });

  it("activePreset", () => {
    expect(activePreset("T")).toEqual({
      filters: { v: 1, teams: ["T"], statusCategory: ["unstarted", "started", "review"] },
      display: { layout: "board", groupBy: "status", orderBy: "manual" },
    });
  });

  it("needsAttentionPreset", () => {
    expect(needsAttentionPreset("T")).toEqual({
      filters: {
        v: 1,
        teams: ["T"],
        priority: [1, 2],
        statusCategory: ["backlog", "unstarted", "started", "review"],
      },
      display: { layout: "list", groupBy: "priority", orderBy: "manual" },
    });
  });

  it("agentLeasesPreset", () => {
    expect(agentLeasesPreset("T")).toEqual({
      filters: { v: 1, teams: ["T"], lease: ["active"] },
      display: { layout: "list", groupBy: "none", orderBy: "updatedAt" },
    });
  });

  it("myActiveWorkPreset", () => {
    expect(myActiveWorkPreset()).toEqual({
      filters: { v: 1, assignee: ["me"], statusCategory: ["unstarted", "started", "review"] },
      display: { layout: "list", groupBy: "status", orderBy: "priority" },
    });
  });

  it("todayBasePreset and thisWeekBasePreset", () => {
    const expected = {
      filters: {
        v: 1,
        assignee: ["me"],
        statusCategory: ["backlog", "unstarted", "started", "review"],
      },
      display: { layout: "list", groupBy: "none", orderBy: "dueDate" },
    };
    expect(todayBasePreset()).toEqual(expected);
    expect(thisWeekBasePreset()).toEqual(expected);
  });

  it("every preset is valid against the filter and display schemas", () => {
    for (const preset of [
      allIssuesPreset("T"),
      activePreset("T"),
      needsAttentionPreset("T"),
      agentLeasesPreset("T"),
      myActiveWorkPreset(),
      todayBasePreset(),
      thisWeekBasePreset(),
    ]) {
      expect(viewFiltersV1Schema.safeParse(preset.filters).success).toBe(true);
      expect(viewDisplaySchema.safeParse(preset.display).success).toBe(true);
    }
  });

  it("returns fresh objects, so a caller cannot corrupt the next one", () => {
    const first = needsAttentionPreset("T");
    first.filters.priority?.push(4);
    first.filters.statusCategory?.push("completed");
    expect(needsAttentionPreset("T").filters.priority).toEqual([1, 2]);
    expect(needsAttentionPreset("T").filters.statusCategory).toEqual([
      "backlog",
      "unstarted",
      "started",
      "review",
    ]);
  });

  it("PRESET_IDS is consistent with the builders", () => {
    expect(PRESET_IDS).toEqual([
      "all-issues",
      "active",
      "needs-attention",
      "agent-leases",
      "my-active-work",
      "today",
      "this-week",
    ]);
  });
});
