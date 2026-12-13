import { describe, expect, it } from "vitest";
import { evaluateView, matchesFilters } from "../evaluate";
import type { EvalContext, EvalIssue } from "../evaluate";
import type { StatusCategory, ViewFiltersV1 } from "../filters";
import {
  activePreset,
  agentLeasesPreset,
  allIssuesPreset,
  myActiveWorkPreset,
  needsAttentionPreset,
  thisWeekBasePreset,
  todayBasePreset,
} from "../presets";

// Fixed clock: Wednesday 2026-12-09, week Monday 2026-12-07 .. Sunday 2026-12-13.
const NOW_MS = Date.UTC(2026, 11, 9, 15, 0, 0);
const TODAY = "2026-12-09";

const STATUS_CATEGORIES_BY_ID: Record<string, StatusCategory> = {
  "s-backlog": "backlog",
  "s-todo": "unstarted",
  "s-doing": "started",
  "s-review": "review",
  "s-done": "completed",
  "s-cancel": "canceled",
  // "s-orphan" is deliberately missing: an unresolved status.
};

const ctx = (overrides: Partial<EvalContext> = {}): EvalContext => ({
  memberId: "m-me",
  today: TODAY,
  weekStartsOn: 1,
  statusCategoryById: new Map(Object.entries(STATUS_CATEGORIES_BY_ID)),
  leasesByIssue: new Map([
    ["i2", { agentName: "builder", expiresAt: NOW_MS + 1000 }],
    // Expired a millisecond ago: not active.
    ["i3", { agentName: "reviewer", expiresAt: NOW_MS - 1 }],
    // Expires exactly now: not active (strictly greater than nowMs is required).
    ["i9", { agentName: "builder", expiresAt: NOW_MS }],
  ]),
  nowMs: NOW_MS,
  ...overrides,
});

const issue = (id: string, fields: Omit<Partial<EvalIssue>, "id">): EvalIssue => ({
  id,
  teamId: "team-a",
  statusId: "s-todo",
  priority: 0,
  labelIds: [],
  ...fields,
});

const ROWS: EvalIssue[] = [
  issue("i1", {
    statusId: "s-todo",
    priority: 1,
    labelIds: ["l1"],
    assigneeMemberId: "m-me",
    projectId: "pr1",
    dueDate: "2026-12-08",
  }),
  issue("i2", {
    statusId: "s-doing",
    priority: 2,
    labelIds: ["l1", "l2"],
    assigneeMemberId: "m-me",
    projectId: null,
    dueDate: "2026-12-09",
  }),
  issue("i3", {
    statusId: "s-review",
    priority: 0,
    assigneeMemberId: "m-other",
    projectId: "pr1",
    dueDate: "2026-12-10",
  }),
  issue("i4", {
    teamId: "team-b",
    statusId: "s-backlog",
    priority: 3,
    labelIds: ["l2"],
    assigneeMemberId: null,
    projectId: "pr2",
    dueDate: "2026-12-13",
  }),
  issue("i5", {
    teamId: "team-b",
    statusId: "s-done",
    priority: 4,
    assigneeMemberId: "m-other",
    dueDate: "2026-12-14",
  }),
  issue("i6", {
    statusId: "s-cancel",
    priority: 2,
    labelIds: ["l3"],
    assigneeMemberId: "m-me",
    projectId: "pr2",
    dueDate: "2026-12-07",
  }),
  issue("i7", { statusId: "s-orphan", priority: 1 }),
  issue("i8", {
    teamId: "team-b",
    statusId: "s-doing",
    priority: 1,
    labelIds: ["l1"],
    assigneeMemberId: "m-me",
    archivedAt: 1_700_000_000_000,
  }),
  issue("i9", {
    statusId: "s-todo",
    priority: 2,
    assigneeMemberId: "m-other",
    projectId: "pr1",
    dueDate: "2026-12-06",
  }),
];

const ids = (filters: ViewFiltersV1, context: EvalContext = ctx()): string[] =>
  evaluateView(filters, ROWS, context).map((row) => row.id);

const NON_ARCHIVED = ["i1", "i2", "i3", "i4", "i5", "i6", "i7", "i9"];

describe("archived issues and the bare filter", () => {
  it("a bare filter matches every non-archived issue, in input order", () => {
    expect(ids({ v: 1 })).toEqual(NON_ARCHIVED);
  });

  it("an archived issue never matches, whatever the filter", () => {
    // i8 would match each of these if it were not archived.
    expect(ids({ v: 1, statusIds: ["s-doing"] })).toEqual(["i2"]);
    expect(ids({ v: 1, assignee: ["me"], labels: ["l1"] })).toEqual(["i1", "i2"]);
    expect(ids({ v: 1, teams: ["team-b"] })).toEqual(["i4", "i5"]);
    expect(matchesFilters({ v: 1 }, ROWS[7]!, ctx())).toBe(false);
  });

  it("does not treat a null archivedAt as archived", () => {
    expect(matchesFilters({ v: 1 }, issue("x", { archivedAt: null }), ctx())).toBe(true);
  });
});

describe("empty arrays and unresolved ids match nothing", () => {
  it.each([
    ["teams", { v: 1, teams: [] }],
    ["statusCategory", { v: 1, statusCategory: [] }],
    ["statusIds", { v: 1, statusIds: [] }],
    ["assignee", { v: 1, assignee: [] }],
    ["priority", { v: 1, priority: [] }],
    ["labels", { v: 1, labels: [] }],
    ["project", { v: 1, project: [] }],
    ["due", { v: 1, due: [] }],
    ["lease", { v: 1, lease: [] }],
  ] satisfies [string, ViewFiltersV1][])("an empty %s matches nothing", (_name, filters) => {
    expect(ids(filters)).toEqual([]);
  });

  it("an id that resolves to nothing matches no row", () => {
    expect(ids({ v: 1, teams: ["team-gone"] })).toEqual([]);
    expect(ids({ v: 1, statusIds: ["s-gone"] })).toEqual([]);
    expect(ids({ v: 1, assignee: ["m-gone"] })).toEqual([]);
    expect(ids({ v: 1, labels: ["l-gone"] })).toEqual([]);
    expect(ids({ v: 1, project: ["pr-gone"] })).toEqual([]);
  });
});

describe("teams", () => {
  it("is membership on the issue team", () => {
    expect(ids({ v: 1, teams: ["team-a"] })).toEqual(["i1", "i2", "i3", "i6", "i7", "i9"]);
    expect(ids({ v: 1, teams: ["team-b"] })).toEqual(["i4", "i5"]);
    expect(ids({ v: 1, teams: ["team-a", "team-b"] })).toEqual(NON_ARCHIVED);
  });
});

describe("statusCategory and statusIds", () => {
  it("matches the category of the resolved status", () => {
    expect(ids({ v: 1, statusCategory: ["unstarted"] })).toEqual(["i1", "i9"]);
    expect(ids({ v: 1, statusCategory: ["started"] })).toEqual(["i2"]);
    expect(ids({ v: 1, statusCategory: ["review"] })).toEqual(["i3"]);
    expect(ids({ v: 1, statusCategory: ["backlog"] })).toEqual(["i4"]);
    expect(ids({ v: 1, statusCategory: ["completed"] })).toEqual(["i5"]);
    expect(ids({ v: 1, statusCategory: ["canceled"] })).toEqual(["i6"]);
    expect(ids({ v: 1, statusCategory: ["unstarted", "started"] })).toEqual(["i1", "i2", "i9"]);
  });

  it("an unresolved status matches no category, even with every category listed", () => {
    expect(
      ids({
        v: 1,
        statusCategory: ["backlog", "unstarted", "started", "review", "completed", "canceled"],
      }),
    ).toEqual(["i1", "i2", "i3", "i4", "i5", "i6", "i9"]);
  });

  it("accepts a plain record for statusCategoryById", () => {
    expect(
      ids(
        { v: 1, statusCategory: ["unstarted"] },
        ctx({ statusCategoryById: STATUS_CATEGORIES_BY_ID }),
      ),
    ).toEqual(["i1", "i9"]);
  });

  it("does not resolve a status id through the record prototype", () => {
    const rows = [issue("p", { statusId: "constructor" })];
    expect(
      evaluateView(
        { v: 1, statusCategory: ["backlog"] },
        rows,
        ctx({ statusCategoryById: STATUS_CATEGORIES_BY_ID }),
      ),
    ).toEqual([]);
  });

  it("statusIds is plain membership, resolved or not", () => {
    expect(ids({ v: 1, statusIds: ["s-todo"] })).toEqual(["i1", "i9"]);
    expect(ids({ v: 1, statusIds: ["s-orphan"] })).toEqual(["i7"]);
    expect(ids({ v: 1, statusIds: ["s-todo", "s-done"] })).toEqual(["i1", "i5", "i9"]);
  });
});

describe("assignee", () => {
  it("me resolves from ctx.memberId", () => {
    expect(ids({ v: 1, assignee: ["me"] })).toEqual(["i1", "i2", "i6"]);
    expect(ids({ v: 1, assignee: ["me"] }, ctx({ memberId: "m-other" }))).toEqual([
      "i3",
      "i5",
      "i9",
    ]);
  });

  it("me matches nothing when the member id is not known yet", () => {
    expect(ids({ v: 1, assignee: ["me"] }, ctx({ memberId: null }))).toEqual([]);
  });

  it("me with a null member id does not match unassigned issues", () => {
    expect(ids({ v: 1, assignee: ["me"] }, ctx({ memberId: null }))).not.toContain("i7");
  });

  it("none matches issues without an assignee", () => {
    expect(ids({ v: 1, assignee: ["none"] })).toEqual(["i4", "i7"]);
  });

  it("matches a member id and combines tokens with OR", () => {
    expect(ids({ v: 1, assignee: ["m-other"] })).toEqual(["i3", "i5", "i9"]);
    expect(ids({ v: 1, assignee: ["me", "none"] })).toEqual(["i1", "i2", "i4", "i6", "i7"]);
    expect(ids({ v: 1, assignee: ["me", "none"] }, ctx({ memberId: null }))).toEqual(["i4", "i7"]);
  });
});

describe("priority", () => {
  it("matches any listed priority", () => {
    expect(ids({ v: 1, priority: [0] })).toEqual(["i3"]);
    expect(ids({ v: 1, priority: [1] })).toEqual(["i1", "i7"]);
    expect(ids({ v: 1, priority: [1, 2] })).toEqual(["i1", "i2", "i6", "i7", "i9"]);
    expect(ids({ v: 1, priority: [4] })).toEqual(["i5"]);
  });
});

describe("labels", () => {
  it("an issue matches when it has ANY listed label", () => {
    expect(ids({ v: 1, labels: ["l1"] })).toEqual(["i1", "i2"]);
    expect(ids({ v: 1, labels: ["l2"] })).toEqual(["i2", "i4"]);
    expect(ids({ v: 1, labels: ["l1", "l3"] })).toEqual(["i1", "i2", "i6"]);
  });
});

describe("project", () => {
  it("matches a project id, the none token, or both", () => {
    expect(ids({ v: 1, project: ["pr1"] })).toEqual(["i1", "i3", "i9"]);
    expect(ids({ v: 1, project: ["pr2"] })).toEqual(["i4", "i6"]);
    expect(ids({ v: 1, project: ["none"] })).toEqual(["i2", "i5", "i7"]);
    expect(ids({ v: 1, project: ["pr1", "none"] })).toEqual(["i1", "i2", "i3", "i5", "i7", "i9"]);
  });
});

describe("due", () => {
  it("overdue is strictly before today", () => {
    expect(ids({ v: 1, due: ["overdue"] })).toEqual(["i1", "i6", "i9"]);
  });

  it("today, tomorrow and none", () => {
    expect(ids({ v: 1, due: ["today"] })).toEqual(["i2"]);
    expect(ids({ v: 1, due: ["tomorrow"] })).toEqual(["i3"]);
    expect(ids({ v: 1, due: ["none"] })).toEqual(["i7"]);
  });

  it("thisWeek is the calendar week containing today (Monday start)", () => {
    // Week 2026-12-07 .. 2026-12-13: includes past days of the week and the Sunday.
    expect(ids({ v: 1, due: ["thisWeek"] })).toEqual(["i1", "i2", "i3", "i4", "i6"]);
  });

  it("thisWeek follows weekStartsOn (Sunday start: 2026-12-06 .. 2026-12-12)", () => {
    expect(ids({ v: 1, due: ["thisWeek"] }, ctx({ weekStartsOn: 7 }))).toEqual([
      "i1",
      "i2",
      "i3",
      "i6",
      "i9",
    ]);
  });

  it("combines tokens with OR", () => {
    expect(ids({ v: 1, due: ["overdue", "today"] })).toEqual(["i1", "i2", "i6", "i9"]);
    expect(ids({ v: 1, due: ["none", "tomorrow"] })).toEqual(["i3", "i7"]);
  });

  it("tomorrow crosses a month and year boundary", () => {
    const row = issue("n", { dueDate: "2027-01-01" });
    expect(matchesFilters({ v: 1, due: ["tomorrow"] }, row, ctx({ today: "2026-12-31" }))).toBe(
      true,
    );
  });
});

describe("lease", () => {
  it("active needs a holder whose expiresAt is strictly after nowMs", () => {
    expect(ids({ v: 1, lease: ["active"] })).toEqual(["i2"]);
  });

  it("none matches an issue without a holder or with an expired one", () => {
    expect(ids({ v: 1, lease: ["none"] })).toEqual(["i1", "i3", "i4", "i5", "i6", "i7", "i9"]);
  });

  it("both tokens match everything, and an empty lease map means no active lease", () => {
    expect(ids({ v: 1, lease: ["active", "none"] })).toEqual(NON_ARCHIVED);
    expect(ids({ v: 1, lease: ["active"] }, ctx({ leasesByIssue: new Map() }))).toEqual([]);
    expect(ids({ v: 1, lease: ["none"] }, ctx({ leasesByIssue: new Map() }))).toEqual(NON_ARCHIVED);
  });
});

describe("AND across fields", () => {
  it("intersects fields and keeps input order", () => {
    expect(
      ids({
        v: 1,
        teams: ["team-a"],
        priority: [1, 2],
        statusCategory: ["backlog", "unstarted", "started", "review"],
      }),
    ).toEqual(["i1", "i2", "i9"]);
    expect(ids({ v: 1, assignee: ["me"], due: ["overdue"], labels: ["l1"] })).toEqual(["i1"]);
    expect(ids({ v: 1, assignee: ["me"], teams: ["team-b"] })).toEqual([]);
  });
});

describe("evaluateView", () => {
  it("preserves input order and does not mutate the input", () => {
    const reversed = [...ROWS].reverse();
    const before = reversed.map((row) => row.id);
    const out = evaluateView({ v: 1, teams: ["team-a"] }, reversed, ctx());
    expect(out.map((row) => row.id)).toEqual(["i9", "i7", "i6", "i3", "i2", "i1"]);
    expect(reversed.map((row) => row.id)).toEqual(before);
  });

  it("returns the original row objects, keeping extra fields", () => {
    const rows = [{ ...ROWS[0]!, title: "keep me" }];
    const out = evaluateView({ v: 1 }, rows, ctx());
    expect(out[0]).toBe(rows[0]);
    expect(out[0]?.title).toBe("keep me");
  });
});

describe("presets evaluated over the fixture", () => {
  it("all-issues returns every non-archived issue of the team", () => {
    expect(ids(allIssuesPreset("team-a").filters)).toEqual(["i1", "i2", "i3", "i6", "i7", "i9"]);
    expect(ids(allIssuesPreset("team-b").filters)).toEqual(["i4", "i5"]);
  });

  it("active returns unstarted, started and review issues of the team", () => {
    expect(ids(activePreset("team-a").filters)).toEqual(["i1", "i2", "i3", "i9"]);
    expect(ids(activePreset("team-b").filters)).toEqual([]);
  });

  it("needs-attention returns urgent and high open issues of the team", () => {
    expect(ids(needsAttentionPreset("team-a").filters)).toEqual(["i1", "i2", "i9"]);
    expect(ids(needsAttentionPreset("team-b").filters)).toEqual([]);
  });

  it("agent-leases returns issues with an active lease", () => {
    expect(ids(agentLeasesPreset("team-a").filters)).toEqual(["i2"]);
    expect(ids(agentLeasesPreset("team-b").filters)).toEqual([]);
  });

  it("my-active-work returns the viewer's unstarted, started and review issues", () => {
    expect(ids(myActiveWorkPreset().filters)).toEqual(["i1", "i2"]);
    expect(ids(myActiveWorkPreset().filters, ctx({ memberId: null }))).toEqual([]);
  });

  it("the today and this-week bases return the viewer's open issues", () => {
    expect(ids(todayBasePreset().filters)).toEqual(["i1", "i2"]);
    expect(ids(thisWeekBasePreset().filters)).toEqual(["i1", "i2"]);
  });
});
