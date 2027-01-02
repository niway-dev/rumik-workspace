/**
 * A small read-only client for the Linear GraphQL API, and the normalized shapes the importer
 * works with. The API key is passed to `createLinearClient` by the caller; this module never reads
 * the environment.
 */

export type LinearTeam = { id: string; key: string; name: string };
/** `type` is Linear's state type: triage, backlog, unstarted, started, completed or canceled. */
export type LinearState = { id: string; name: string; type: string; teamId: string };
export type LinearLabel = {
  id: string;
  name: string;
  color: string;
  /** `null` for a workspace-wide label. */
  teamId: string | null;
  isGroup: boolean;
  /** The label group this label belongs to, if any. */
  parentId?: string | null;
};
export type LinearProject = {
  id: string;
  name: string;
  /** backlog, planned, started, paused, completed or canceled. */
  state: string;
  startDate: string | null;
  targetDate: string | null;
  leadEmail: string | null;
  teamIds: string[];
};
export type LinearComment = {
  id: string;
  body: string;
  createdAt: string;
  parentId: string | null;
  authorName: string | null;
  authorEmail: string | null;
};
export type LinearIssue = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  description: string | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number;
  estimate: number | null;
  dueDate: string | null;
  startedAt: string | null;
  createdAt: string;
  stateId: string;
  stateType: string;
  teamId: string;
  assigneeEmail: string | null;
  labelIds: string[];
  projectId: string | null;
  parentId: string | null;
  comments: LinearComment[];
};
export type LinearData = {
  teams: LinearTeam[];
  states: LinearState[];
  labels: LinearLabel[];
  projects: LinearProject[];
  issues: LinearIssue[];
};

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type LinearClientOptions = {
  apiKey: string;
  fetch?: Fetch;
  /** Replaced in tests so a retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
  endpoint?: string;
  /** How long one attempt (fetch and body read) may take; 30 000 ms by default. */
  timeoutMs?: number;
};

export type LinearClient = {
  request<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
};

const MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 60_000;

/**
 * How long to wait before retrying: Linear's own `Retry-After` (seconds) or
 * `X-RateLimit-Requests-Reset` (epoch milliseconds) when sent, else exponential backoff.
 */
function retryDelay(response: Response, attempt: number, now: number): number {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0)
    return Math.min(retryAfter * 1000, MAX_WAIT_MS);
  const reset = Number(response.headers.get("x-ratelimit-requests-reset"));
  if (Number.isFinite(reset) && reset > now) return Math.min(reset - now, MAX_WAIT_MS);
  return 2 ** attempt * 1000;
}

export class LinearApiError extends Error {}

const MAX_TIMEOUT_MS = 2_147_483_647;

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createLinearClient(options: LinearClientOptions): LinearClient {
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const endpoint = options.endpoint ?? "https://api.linear.app/graphql";
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(
      `The Linear request timeout must be a positive finite number up to ${MAX_TIMEOUT_MS} ms; got ${String(options.timeoutMs)}.`,
    );
  }

  return {
    async request<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
      for (let attempt = 1; ; attempt += 1) {
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
        let retryWait: number | null = null;
        try {
          const response = await abortable(
            doFetch(endpoint, {
              method: "POST",
              // A personal API key goes in the header as is; "Bearer" is for OAuth tokens.
              headers: { "content-type": "application/json", authorization: options.apiKey },
              body: JSON.stringify({ query, variables }),
              signal: controller.signal,
            }),
            controller.signal,
          );
          const payload = (await abortable(
            response.json().catch((error: unknown) => {
              if (timedOut) throw error;
              return null;
            }),
            controller.signal,
          )) as {
            data?: T;
            errors?: { message: string; extensions?: { code?: string } }[];
          } | null;
          const rateLimited =
            response.status === 429 ||
            (payload?.errors ?? []).some((e) => e.extensions?.code === "RATELIMITED");
          if ((rateLimited || response.status >= 500) && attempt < MAX_ATTEMPTS) {
            retryWait = retryDelay(response, attempt, Date.now());
          } else {
            if (response.status === 401 || response.status === 403) {
              throw new LinearApiError("Linear refused the API key (check LINEAR_API_KEY).");
            }
            if (payload === null || payload.errors?.length || payload.data === undefined) {
              const detail =
                payload?.errors?.map((e) => e.message).join("; ") ?? `HTTP ${response.status}`;
              throw new LinearApiError(`Linear API error: ${detail}`);
            }
            return payload.data;
          }
        } catch (error) {
          if (error instanceof LinearApiError) throw error;
          if (attempt >= MAX_ATTEMPTS) {
            if (timedOut) {
              throw new Error(`Linear request timed out after ${timeoutMs} ms.`, { cause: error });
            }
            throw error;
          }
          retryWait = Math.min(2 ** attempt * 1000, MAX_WAIT_MS);
        } finally {
          clearTimeout(timer);
        }
        if (retryWait !== null) await sleep(retryWait);
      }
    },
  };
}

type PageInfo = { hasNextPage: boolean; endCursor: string | null };
type Connection<N> = { nodes: N[]; pageInfo: PageInfo };

function nextPageCursor(info: PageInfo, what: string): string | null {
  if (!info.hasNextPage) return null;
  if (info.endCursor === null) {
    throw new LinearApiError(`Linear said ${what} has more pages but gave no end cursor.`);
  }
  return info.endCursor;
}

/** Every node of a connection, following `endCursor` until `hasNextPage` is false. */
async function allPages<N, D>(
  client: LinearClient,
  query: string,
  variables: Record<string, unknown>,
  pick: (data: D) => Connection<N>,
  startAfter: string | null = null,
): Promise<N[]> {
  const nodes: N[] = [];
  let after: string | null = startAfter;
  for (;;) {
    const page = pick(await client.request<D>(query, { ...variables, after }));
    nodes.push(...page.nodes);
    const cursor = nextPageCursor(page.pageInfo, "this list");
    if (cursor === null) return nodes;
    after = cursor;
  }
}

const PAGE_INFO = "pageInfo { hasNextPage endCursor }";
const COMMENT_FIELDS = "id body createdAt parent { id } user { name email }";

const TEAMS = `query($after: String) { teams(first: 100, after: $after) { nodes { id key name } ${PAGE_INFO} } }`;
const STATES = `query($after: String) { workflowStates(first: 100, after: $after) { nodes { id name type team { id } } ${PAGE_INFO} } }`;
const LABELS = `query($after: String) { issueLabels(first: 100, after: $after) { nodes { id name color isGroup parent { id } team { id } } ${PAGE_INFO} } }`;
const PROJECTS = `query($after: String) { projects(first: 50, after: $after) { nodes { id name state startDate targetDate lead { email } teams(first: 50) { nodes { id } ${PAGE_INFO} } } ${PAGE_INFO} } }`;
/** The fields read for one issue; the same text serves the team listing and a lookup by identifier. */
const ISSUE_FIELDS = `
      id identifier url title description priority estimate dueDate startedAt createdAt
      state { id type } team { id } assignee { email } project { id } parent { id }
      labels(first: 50) { nodes { id } ${PAGE_INFO} }
      comments(first: 50) { nodes { ${COMMENT_FIELDS} } ${PAGE_INFO} }`;
const ISSUES = `query($filter: IssueFilter, $after: String) {
  issues(first: 25, after: $after, filter: $filter, orderBy: createdAt) {
    nodes {${ISSUE_FIELDS}
    }
    ${PAGE_INFO}
  }
}`;
/** Linear accepts the identifier (`ENG-12`) where the query says `id`. */
const ISSUE_BY_IDENTIFIER = `query($id: String!) { issue(id: $id) {${ISSUE_FIELDS}
} }`;
const MORE_COMMENTS = `query($id: String!, $after: String) { issue(id: $id) { comments(first: 50, after: $after) { nodes { ${COMMENT_FIELDS} } ${PAGE_INFO} } } }`;
const MORE_LABELS = `query($id: String!, $after: String) { issue(id: $id) { labels(first: 50, after: $after) { nodes { id } ${PAGE_INFO} } } }`;
const MORE_PROJECT_TEAMS = `query($id: String!, $after: String) { project(id: $id) { teams(first: 50, after: $after) { nodes { id } ${PAGE_INFO} } } }`;

type RawComment = {
  id: string;
  body: string;
  createdAt: string;
  parent: { id: string } | null;
  user: { name: string | null; email: string | null } | null;
};
type RawLabel = {
  id: string;
  name: string;
  color: string;
  isGroup: boolean;
  parent?: { id: string } | null;
  team: { id: string } | null;
};
type RawProject = {
  id: string;
  name: string;
  state: string;
  startDate: string | null;
  targetDate: string | null;
  lead: { email: string | null } | null;
  teams: Connection<{ id: string }>;
};
type RawIssue = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  description: string | null;
  priority: number;
  estimate: number | null;
  dueDate: string | null;
  startedAt: string | null;
  createdAt: string;
  state: { id: string; type: string };
  team: { id: string };
  assignee: { email: string | null } | null;
  project: { id: string } | null;
  parent: { id: string } | null;
  labels: Connection<{ id: string }>;
  comments: Connection<RawComment>;
};

function toComment(raw: RawComment): LinearComment {
  return {
    id: raw.id,
    body: raw.body,
    createdAt: raw.createdAt,
    parentId: raw.parent?.id ?? null,
    authorName: raw.user?.name ?? null,
    authorEmail: raw.user?.email ?? null,
  };
}

export type FetchOptions = {
  /** Keys (such as `ENG`) of the Linear teams whose issues are read. */
  teamKeys: string[];
  includeClosed: boolean;
  log?: (line: string) => void;
};

/** What the issues refer to by id: teams, workflow states, labels and projects. */
export type LinearReference = Pick<LinearData, "teams" | "states" | "labels" | "projects">;

/** The teams, workflow states, labels and projects of the Linear workspace: reads only, paginated to the end. */
export async function fetchLinearReference(client: LinearClient): Promise<LinearReference> {
  const teams = await allPages<LinearTeam, { teams: Connection<LinearTeam> }>(
    client,
    TEAMS,
    {},
    (d) => d.teams,
  );
  const states = (
    await allPages<
      { id: string; name: string; type: string; team: { id: string } },
      {
        workflowStates: Connection<{
          id: string;
          name: string;
          type: string;
          team: { id: string };
        }>;
      }
    >(client, STATES, {}, (d) => d.workflowStates)
  ).map((s) => ({ id: s.id, name: s.name, type: s.type, teamId: s.team.id }));
  const labels = (
    await allPages<RawLabel, { issueLabels: Connection<RawLabel> }>(
      client,
      LABELS,
      {},
      (d) => d.issueLabels,
    )
  ).map((l) => ({
    id: l.id,
    name: l.name,
    color: l.color,
    teamId: l.team?.id ?? null,
    isGroup: l.isGroup,
    parentId: l.parent?.id ?? null,
  }));
  const rawProjects = await allPages<RawProject, { projects: Connection<RawProject> }>(
    client,
    PROJECTS,
    {},
    (d) => d.projects,
  );
  const projects: LinearProject[] = [];
  for (const p of rawProjects) {
    const teamIds = p.teams.nodes.map((t) => t.id);
    const teamCursor = nextPageCursor(p.teams.pageInfo, `the teams of project ${p.id}`);
    if (teamCursor !== null) {
      const more = await allPages<
        { id: string },
        { project: { teams: Connection<{ id: string }> } }
      >(client, MORE_PROJECT_TEAMS, { id: p.id }, (d) => d.project.teams, teamCursor);
      const seen = new Set(teamIds);
      for (const team of more) {
        if (seen.has(team.id)) continue;
        seen.add(team.id);
        teamIds.push(team.id);
      }
    }
    projects.push({
      id: p.id,
      name: p.name,
      state: p.state,
      startDate: p.startDate,
      targetDate: p.targetDate,
      leadEmail: p.lead?.email ?? null,
      teamIds,
    });
  }
  return { teams, states, labels, projects };
}

/** One raw issue as the importer's shape, reading the comments past the first page. */
async function readIssue(client: LinearClient, raw: RawIssue): Promise<LinearIssue> {
  const labelIds = raw.labels.nodes.map((l) => l.id);
  const labelCursor = nextPageCursor(raw.labels.pageInfo, `the labels of ${raw.identifier}`);
  if (labelCursor !== null) {
    const more = await allPages<{ id: string }, { issue: { labels: Connection<{ id: string }> } }>(
      client,
      MORE_LABELS,
      { id: raw.id },
      (d) => d.issue.labels,
      labelCursor,
    );
    const seen = new Set(labelIds);
    for (const label of more) {
      if (seen.has(label.id)) continue;
      seen.add(label.id);
      labelIds.push(label.id);
    }
  }
  const comments = raw.comments.nodes.map(toComment);
  const commentsCursor = nextPageCursor(raw.comments.pageInfo, `the comments of ${raw.identifier}`);
  if (commentsCursor !== null) {
    const more = await allPages<RawComment, { issue: { comments: Connection<RawComment> } }>(
      client,
      MORE_COMMENTS,
      { id: raw.id },
      (d) => d.issue.comments,
      commentsCursor,
    );
    const seen = new Set(comments.map((c) => c.id));
    comments.push(...more.map(toComment).filter((c) => !seen.has(c.id)));
  }
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    id: raw.id,
    identifier: raw.identifier,
    url: raw.url,
    title: raw.title,
    description: raw.description,
    priority: raw.priority,
    estimate: raw.estimate,
    dueDate: raw.dueDate,
    startedAt: raw.startedAt,
    createdAt: raw.createdAt,
    stateId: raw.state.id,
    stateType: raw.state.type,
    teamId: raw.team.id,
    assigneeEmail: raw.assignee?.email ?? null,
    labelIds,
    projectId: raw.project?.id ?? null,
    parentId: raw.parent?.id ?? null,
    comments,
  };
}

/** Every issue of one Linear team (open ones only unless `includeClosed`), comments included. */
export async function fetchTeamIssues(
  client: LinearClient,
  teamId: string,
  options: { includeClosed: boolean; log?: (line: string) => void },
): Promise<LinearIssue[]> {
  const filter: Record<string, unknown> = { team: { id: { eq: teamId } } };
  if (!options.includeClosed) filter.state = { type: { nin: ["completed", "canceled"] } };
  const raws = await allPages<RawIssue, { issues: Connection<RawIssue> }>(
    client,
    ISSUES,
    { filter },
    (d) => d.issues,
  );
  options.log?.(`Linear: read ${raws.length} issues of team ${teamId}`);
  const issues: LinearIssue[] = [];
  for (const raw of raws) issues.push(await readIssue(client, raw));
  return issues;
}

/** One issue by its identifier (`ENG-12`), or `null` when Linear has none. */
export async function fetchIssueByIdentifier(
  client: LinearClient,
  identifier: string,
): Promise<LinearIssue | null> {
  let raw: RawIssue | null;
  try {
    raw = (
      await client.request<{ issue: RawIssue | null }>(ISSUE_BY_IDENTIFIER, { id: identifier })
    ).issue;
  } catch (error) {
    if (error instanceof LinearApiError && /not found/i.test(error.message)) return null;
    throw error;
  }
  return raw === null ? null : await readIssue(client, raw);
}

/** Everything the importer needs from Linear: reads only, paginated to the end. */
export async function fetchLinearData(
  client: LinearClient,
  options: FetchOptions,
): Promise<LinearData> {
  const reference = await fetchLinearReference(client);
  const wanted = new Set(options.teamKeys.map((key) => key.toUpperCase()));
  const issues: LinearIssue[] = [];
  for (const team of reference.teams.filter((t) => wanted.has(t.key.toUpperCase()))) {
    issues.push(
      ...(await fetchTeamIssues(client, team.id, {
        includeClosed: options.includeClosed,
        ...(options.log === undefined ? {} : { log: options.log }),
      })),
    );
  }
  return { ...reference, issues };
}
