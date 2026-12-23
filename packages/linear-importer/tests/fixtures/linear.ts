import type { Fetch } from "../../src/linear";

/**
 * Hand-written Linear GraphQL responses (the shape of the real API, trimmed to the fields the
 * importer asks for). Two teams, so a mapping can leave one out; one issue has a second page of
 * comments; there is a triage state, a label group, and a closed issue.
 */

const page = <N>(nodes: N[], next: string | null = null) => ({
  nodes,
  pageInfo: { hasNextPage: next !== null, endCursor: next },
});

export const TEAM_ENG = { id: "t-eng", key: "ENG", name: "Engineering" };
export const TEAM_OPS = { id: "t-ops", key: "OPS", name: "Operations" };

const states = [
  { id: "s-backlog", name: "Backlog", type: "backlog", team: { id: "t-eng" } },
  { id: "s-triage", name: "Triage", type: "triage", team: { id: "t-eng" } },
  { id: "s-progress", name: "In Progress", type: "started", team: { id: "t-eng" } },
  { id: "s-done", name: "Done", type: "completed", team: { id: "t-eng" } },
  { id: "s-ops-todo", name: "Todo", type: "unstarted", team: { id: "t-ops" } },
];

const labels = [
  { id: "l-bug", name: "Bug", color: "#eb5757", isGroup: false, team: null },
  { id: "l-group", name: "Area", color: "#4ea7fc", isGroup: true, team: { id: "t-eng" } },
  { id: "l-api", name: "API", color: "#4ea7fc", isGroup: false, team: { id: "t-eng" } },
  { id: "l-ops", name: "Ops only", color: "#f2c94c", isGroup: false, team: { id: "t-ops" } },
  { id: "l-badcolor", name: "Odd", color: "red", isGroup: false, team: null },
];

const projects = [
  {
    id: "p-launch",
    name: "Launch",
    state: "started",
    startDate: "2026-01-05",
    targetDate: "2026-03-01",
    lead: { email: "owner@example.com" },
    teams: {
      nodes: [{ id: "t-eng" }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  },
  {
    id: "p-shared",
    name: "Cross-team",
    state: "backlog",
    startDate: null,
    targetDate: null,
    lead: { email: "stranger@elsewhere.test" },
    teams: {
      nodes: [{ id: "t-eng" }, { id: "t-ops" }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  },
  {
    id: "p-ops",
    name: "Ops project",
    state: "planned",
    startDate: null,
    targetDate: null,
    lead: null,
    teams: {
      nodes: [{ id: "t-ops" }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  },
];

const comment = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  body: `Comment ${id}`,
  createdAt,
  parent: null,
  user: { name: "Owner", email: "owner@example.com" },
  ...extra,
});

export const ISSUE_PARENT = {
  id: "i-parent",
  identifier: "ENG-1",
  url: "https://linear.app/acme/issue/ENG-1/parent",
  title: "Parent issue",
  description: "# Plan\n\n- one\n- two\n\nSee **docs**.",
  priority: 2,
  estimate: 3,
  dueDate: "2026-03-10",
  startedAt: "2026-02-01T10:00:00.000Z",
  createdAt: "2026-01-10T09:00:00.000Z",
  state: { id: "s-progress", type: "started" },
  team: { id: "t-eng" },
  assignee: { email: "owner@example.com" },
  project: { id: "p-launch" },
  parent: null,
  labels: {
    nodes: [{ id: "l-bug" }, { id: "l-api" }],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
  comments: {
    nodes: [
      comment("c-1", "2026-01-11T09:00:00.000Z"),
      comment("c-2", "2026-01-12T09:00:00.000Z", { parent: { id: "c-1" } }),
    ],
    pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
  },
};

export const ISSUE_CHILD = {
  id: "i-child",
  identifier: "ENG-2",
  url: "https://linear.app/acme/issue/ENG-2/child",
  title: "Child issue",
  description: null,
  priority: 0,
  estimate: 0.5,
  dueDate: "2026-01-01",
  startedAt: "2026-02-01T10:00:00.000Z",
  createdAt: "2026-01-09T09:00:00.000Z",
  state: { id: "s-triage", type: "triage" },
  team: { id: "t-eng" },
  assignee: { email: "nobody@elsewhere.test" },
  project: null,
  parent: { id: "i-parent" },
  labels: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  comments: {
    nodes: [comment("c-3", "2026-01-13T09:00:00.000Z", { body: "   ", user: null })],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
};

export const ISSUE_CLOSED = {
  ...ISSUE_CHILD,
  id: "i-closed",
  identifier: "ENG-3",
  url: "https://linear.app/acme/issue/ENG-3/closed",
  title: "Closed issue",
  description: "Done long ago",
  estimate: null,
  dueDate: null,
  parent: null,
  state: { id: "s-done", type: "completed" },
  comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
};

export const ISSUE_OPS = {
  ...ISSUE_CHILD,
  id: "i-ops",
  identifier: "OPS-1",
  url: "https://linear.app/acme/issue/OPS-1/ops",
  title: "Ops issue",
  team: { id: "t-ops" },
  state: { id: "s-ops-todo", type: "unstarted" },
  parent: null,
  comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
};

export type FakeLinear = {
  fetch: Fetch;
  requests: { query: string; variables: Record<string, unknown>; authorization: string }[];
};

/** A `fetch` that answers the importer's queries from the fixture, honoring `includeClosed` and cursors. */
export function fakeLinear(): FakeLinear {
  const requests: FakeLinear["requests"] = [];
  const respond = (data: unknown) =>
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fetch: Fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    const headers = init.headers as Record<string, string>;
    requests.push({
      query: body.query,
      variables: body.variables,
      authorization: headers.authorization ?? "",
    });
    const q = body.query;
    if (q.includes("teams(first: 100")) return respond({ teams: page([TEAM_ENG, TEAM_OPS]) });
    if (q.includes("workflowStates")) return respond({ workflowStates: page(states) });
    if (q.includes("issueLabels")) {
      // Two pages, so the cursor loop is exercised: the second page is asked for with the first's cursor.
      const after = body.variables.after;
      if (after === null || after === undefined) {
        return respond({ issueLabels: page(labels.slice(0, 2), "labels-page-2") });
      }
      if (after !== "labels-page-2") throw new Error(`unexpected cursor ${String(after)}`);
      return respond({ issueLabels: page(labels.slice(2)) });
    }
    if (q.includes("projects(first: 50")) return respond({ projects: page(projects) });
    if (q.includes("issue(id: $id)") && q.includes("identifier")) {
      // A lookup by identifier (`rumik import linear ENG-1`).
      const found = [ISSUE_PARENT, ISSUE_CHILD, ISSUE_CLOSED, ISSUE_OPS].find(
        (i) => i.identifier === body.variables.id,
      );
      if (found === undefined) {
        return new Response(
          JSON.stringify({ errors: [{ message: "Entity not found: Issue" }], data: null }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return respond({ issue: found });
    }
    if (q.includes("issue(id: $id)")) {
      return respond({
        issue: {
          // Only what follows the cursor the importer was handed (`cursor-1`, after the first 50).
          comments: page(
            body.variables.after === "cursor-1"
              ? [comment("c-4", "2026-01-14T09:00:00.000Z", { user: { name: "Zed", email: null } })]
              : [],
          ),
        },
      });
    }
    const filter = body.variables.filter as {
      team: { id: { eq: string } };
      state?: { type: { nin: string[] } };
    };
    const all = [ISSUE_PARENT, ISSUE_CHILD, ISSUE_CLOSED, ISSUE_OPS];
    const nodes = all.filter(
      (i) =>
        i.team.id === filter.team.id.eq &&
        (filter.state === undefined || !filter.state.type.nin.includes(i.state.type)),
    );
    return respond({ issues: page(nodes) });
  };
  return { fetch, requests };
}
