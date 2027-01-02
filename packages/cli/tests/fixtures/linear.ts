/**
 * Hand-written Linear GraphQL responses, trimmed to the fields `rumik import linear` asks for.
 * One Linear team (ENG) and one other (OPS), and issues chosen so every mapping rule has a case:
 * a parent and its sub-issue, a reply, a second page of comments, a label and a project that
 * Rumik lacks, a state with no Rumik category, and a closed issue.
 */

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const page = <N>(nodes: N[], next: string | null = null) => ({
  nodes,
  pageInfo: { hasNextPage: next !== null, endCursor: next },
});

const states = [
  { id: "s-backlog", name: "Backlog", type: "backlog", team: { id: "t-eng" } },
  { id: "s-triage", name: "Triage", type: "triage", team: { id: "t-eng" } },
  { id: "s-progress", name: "In Progress", type: "started", team: { id: "t-eng" } },
  { id: "s-done", name: "Done", type: "completed", team: { id: "t-eng" } },
  { id: "s-cancel", name: "Duplicate", type: "canceled", team: { id: "t-eng" } },
];

const labels = [
  { id: "l-bug", name: "bug", color: "#eb5757", isGroup: false, team: null },
  { id: "l-api", name: "API", color: "#4ea7fc", isGroup: false, team: { id: "t-eng" } },
  { id: "l-mystery", name: "Mystery", color: "#f2c94c", isGroup: false, team: { id: "t-eng" } },
];

const projects = [
  {
    id: "p-importer",
    name: "importer",
    state: "started",
    startDate: null,
    targetDate: null,
    lead: null,
    teams: { nodes: [{ id: "t-eng" }], pageInfo: { hasNextPage: false, endCursor: null } },
  },
  {
    id: "p-gone",
    name: "Retired project",
    state: "started",
    startDate: null,
    targetDate: null,
    lead: null,
    teams: { nodes: [{ id: "t-eng" }], pageInfo: { hasNextPage: false, endCursor: null } },
  },
];

const comment = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  body: `Comment ${id}`,
  createdAt,
  parent: null,
  user: { name: "Marta Ríos", email: "marta@example.com" },
  ...extra,
});

const noComments = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };

export const PARENT = {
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
  assignee: { email: "marta@example.com" },
  project: { id: "p-importer" },
  parent: null,
  labels: {
    nodes: [{ id: "l-bug" }, { id: "l-api" }, { id: "l-mystery" }],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
  comments: {
    nodes: [
      comment("c-1", "2026-01-11T09:05:00.000Z"),
      comment("c-2", "2026-01-12T09:00:00.000Z", {
        parent: { id: "c-1" },
        user: { name: null, email: "dev@example.com" },
      }),
      comment("c-blank", "2026-01-12T10:00:00.000Z", { body: "   " }),
    ],
    pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
  },
};

/** An issue that loses nothing: every value of it has a counterpart in Rumik. */
export const CLEAN = {
  ...PARENT,
  id: "i-clean",
  identifier: "ENG-5",
  url: "https://linear.app/acme/issue/ENG-5/clean",
  title: "Clean issue",
  assignee: null,
  labels: {
    nodes: [{ id: "l-bug" }, { id: "l-api" }],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
};

export const CHILD = {
  id: "i-child",
  identifier: "ENG-2",
  url: "https://linear.app/acme/issue/ENG-2/child",
  title: "Child issue",
  description: null,
  priority: 0,
  estimate: 0.5,
  dueDate: "2026-01-01",
  startedAt: "2026-02-01T10:00:00.000Z",
  createdAt: "2026-01-11T09:00:00.000Z",
  state: { id: "s-triage", type: "triage" },
  team: { id: "t-eng" },
  assignee: null,
  project: { id: "p-gone" },
  parent: { id: "i-parent" },
  labels: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  comments: noComments,
};

export const CLOSED = {
  ...CHILD,
  id: "i-closed",
  identifier: "ENG-3",
  url: "https://linear.app/acme/issue/ENG-3/closed",
  title: "Closed issue",
  description: "Done long ago",
  estimate: null,
  dueDate: null,
  startedAt: null,
  parent: null,
  project: null,
  state: { id: "s-done", type: "completed" },
};

export const DUPLICATE = {
  ...CLOSED,
  id: "i-dup",
  identifier: "ENG-4",
  url: "https://linear.app/acme/issue/ENG-4/dup",
  title: "Duplicate issue",
  state: { id: "s-cancel", type: "canceled" },
};

export const ALL = [PARENT, CHILD, CLOSED, DUPLICATE];

export type FakeLinear = {
  fetch: Fetch;
  requests: { query: string; variables: Record<string, unknown>; authorization: string }[];
};

export type FakeLinearOptions = {
  status?: number;
  issues?: object[];
  states?: object[];
  labels?: object[];
  projects?: object[];
};

export const STATES = states;
export const LABELS = labels;

/** A `fetch` that answers the queries the CLI sends, honoring `includeClosed` and comment cursors. */
export function fakeLinear(options: FakeLinearOptions = {}): FakeLinear {
  const requests: FakeLinear["requests"] = [];
  const issues = (options.issues ?? ALL) as typeof ALL;
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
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
    if (options.status !== undefined)
      return json({ errors: [{ message: "denied" }] }, options.status);
    const q = body.query;
    if (q.includes("teams(first: 100")) {
      return json({
        data: {
          teams: page([
            { id: "t-eng", key: "ENG", name: "Engineering" },
            { id: "t-ops", key: "OPS", name: "Operations" },
          ]),
        },
      });
    }
    if (q.includes("workflowStates"))
      return json({ data: { workflowStates: page(options.states ?? states) } });
    if (q.includes("issueLabels"))
      return json({ data: { issueLabels: page(options.labels ?? labels) } });
    if (q.includes("projects(first: 50"))
      return json({ data: { projects: page(options.projects ?? projects) } });
    if (q.includes("comments(first: 50, after: $after)")) {
      return json({
        data: {
          issue: {
            comments: page(
              body.variables.after === "cursor-1"
                ? [
                    comment("c-4", "2026-01-14T09:00:00.000Z", {
                      user: { name: "Zed", email: null },
                    }),
                  ]
                : [],
            ),
          },
        },
      });
    }
    if (q.includes("issue(id: $id)")) {
      const found = issues.find((i) => i.identifier === body.variables.id);
      return found === undefined
        ? json({ errors: [{ message: "Entity not found: Issue" }], data: null })
        : json({ data: { issue: found } });
    }
    const filter = body.variables.filter as {
      team: { id: { eq: string } };
      state?: { type: { nin: string[] } };
    };
    const nodes = issues.filter(
      (i) =>
        i.team.id === filter.team.id.eq &&
        (filter.state === undefined || !filter.state.type.nin.includes(i.state.type)),
    );
    return json({ data: { issues: page(nodes) } });
  };
  return { fetch, requests };
}
