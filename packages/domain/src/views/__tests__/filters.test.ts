import { describe, expect, it } from "vitest";
import {
  DUE_TOKENS,
  LEASE_TOKENS,
  MAX_PINS,
  OPEN_STATUS_CATEGORIES,
  STATUS_CATEGORIES,
  collectFilterIds,
  parseViewFilters,
  viewDisplaySchema,
  viewFiltersV1Schema,
} from "../filters";

describe("constants", () => {
  it("lists every closed enum", () => {
    expect(STATUS_CATEGORIES).toEqual([
      "backlog",
      "unstarted",
      "started",
      "review",
      "completed",
      "canceled",
    ]);
    expect(OPEN_STATUS_CATEGORIES).toEqual(["backlog", "unstarted", "started", "review"]);
    expect(DUE_TOKENS).toEqual(["overdue", "today", "tomorrow", "thisWeek", "none"]);
    expect(LEASE_TOKENS).toEqual(["active", "none"]);
    expect(MAX_PINS).toBe(50);
  });
});

describe("viewFiltersV1Schema", () => {
  it("accepts the bare version and a full filter", () => {
    expect(viewFiltersV1Schema.safeParse({ v: 1 }).success).toBe(true);
    const full = {
      v: 1,
      teams: ["t1"],
      statusCategory: ["started", "review"],
      statusIds: ["s1"],
      assignee: ["me", "none", "m1"],
      priority: [0, 1, 2, 3, 4],
      labels: ["l1"],
      project: ["none", "p1"],
      due: ["overdue", "today", "tomorrow", "thisWeek", "none"],
      lease: ["active", "none"],
    };
    const parsed = viewFiltersV1Schema.safeParse(full);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(full);
  });

  it("keeps an empty array as an empty array, never as absent", () => {
    const parsed = viewFiltersV1Schema.parse({ v: 1, labels: [] });
    expect(parsed.labels).toEqual([]);
  });

  it("rejects out-of-range or non-integer priorities and unknown enum tokens", () => {
    expect(viewFiltersV1Schema.safeParse({ v: 1, priority: [5] }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, priority: [-1] }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, priority: [1.5] }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, statusCategory: ["done"] }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, due: ["nextWeek"] }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, lease: ["expired"] }).success).toBe(false);
  });

  it("caps each array at 200 entries", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
    expect(viewFiltersV1Schema.safeParse({ v: 1, labels: ids(200) }).success).toBe(true);
    expect(viewFiltersV1Schema.safeParse({ v: 1, labels: ids(201) }).success).toBe(false);
    expect(viewFiltersV1Schema.safeParse({ v: 1, teams: ids(201) }).success).toBe(false);
  });

  it("rejects an unknown key", () => {
    expect(viewFiltersV1Schema.safeParse({ v: 1, sprint: ["x"] }).success).toBe(false);
  });
});

describe("parseViewFilters", () => {
  it("returns the filters for a valid value", () => {
    expect(parseViewFilters({ v: 1, teams: ["t1"] })).toEqual({
      ok: true,
      filters: { v: 1, teams: ["t1"] },
    });
  });

  it("flags a newer version as unsupported-version", () => {
    expect(parseViewFilters({ v: 2 })).toEqual({ ok: false, reason: "unsupported-version" });
    expect(parseViewFilters({ v: 2, futureField: true })).toEqual({
      ok: false,
      reason: "unsupported-version",
    });
  });

  it("treats everything else as invalid", () => {
    for (const raw of [
      { v: 0 },
      { v: -1 },
      { v: "2" },
      { v: 1.5 },
      {},
      null,
      undefined,
      "garbage",
      42,
      [],
      { v: 1, extra: true },
      { v: 1, priority: [9] },
    ]) {
      expect(parseViewFilters(raw)).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("rejects an array over the cap", () => {
    const labels = Array.from({ length: 201 }, (_, i) => `l${i}`);
    expect(parseViewFilters({ v: 1, labels })).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("viewDisplaySchema", () => {
  it("accepts a list display with optional fields", () => {
    const display = {
      layout: "list",
      groupBy: "priority",
      orderBy: "dueDate",
      fields: ["key", "status"],
    };
    expect(viewDisplaySchema.parse(display)).toEqual(display);
    expect(
      viewDisplaySchema.safeParse({ layout: "calendar", groupBy: "none", orderBy: "manual" })
        .success,
    ).toBe(true);
  });

  it("requires groupBy status for the board layout", () => {
    expect(
      viewDisplaySchema.safeParse({ layout: "board", groupBy: "status", orderBy: "manual" })
        .success,
    ).toBe(true);
    for (const groupBy of ["assignee", "priority", "project", "none"]) {
      expect(
        viewDisplaySchema.safeParse({ layout: "board", groupBy, orderBy: "manual" }).success,
      ).toBe(false);
    }
  });

  it("rejects unknown enum values, duplicate fields and unknown keys", () => {
    expect(
      viewDisplaySchema.safeParse({ layout: "gantt", groupBy: "none", orderBy: "manual" }).success,
    ).toBe(false);
    expect(
      viewDisplaySchema.safeParse({ layout: "list", groupBy: "team", orderBy: "manual" }).success,
    ).toBe(false);
    expect(
      viewDisplaySchema.safeParse({ layout: "list", groupBy: "none", orderBy: "title" }).success,
    ).toBe(false);
    expect(
      viewDisplaySchema.safeParse({
        layout: "list",
        groupBy: "none",
        orderBy: "manual",
        fields: ["key", "key"],
      }).success,
    ).toBe(false);
    expect(
      viewDisplaySchema.safeParse({
        layout: "list",
        groupBy: "none",
        orderBy: "manual",
        fields: ["title"],
      }).success,
    ).toBe(false);
    expect(
      viewDisplaySchema.safeParse({
        layout: "list",
        groupBy: "none",
        orderBy: "manual",
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("collectFilterIds", () => {
  it("returns the real ids a filter names and drops the me/none tokens", () => {
    expect(
      collectFilterIds({
        v: 1,
        teams: ["t1", "t2"],
        statusIds: ["s1"],
        assignee: ["me", "none", "m1", "m2"],
        labels: ["l1"],
        project: ["none", "p1"],
        statusCategory: ["started"],
        priority: [1],
      }),
    ).toEqual({
      teams: ["t1", "t2"],
      statusIds: ["s1"],
      assignee: ["m1", "m2"],
      labels: ["l1"],
      project: ["p1"],
    });
  });

  it("returns empty lists for a bare filter and de-duplicates", () => {
    expect(collectFilterIds({ v: 1 })).toEqual({
      teams: [],
      statusIds: [],
      assignee: [],
      labels: [],
      project: [],
    });
    expect(collectFilterIds({ v: 1, labels: ["l1", "l1", "l2"] }).labels).toEqual(["l1", "l2"]);
  });
});
