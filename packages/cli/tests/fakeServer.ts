import { ROUTES, parseMarkdown, type FetchLike, type RouteName } from "@rumik/agent-sdk";
import { mergeDocuments } from "@rumik/domain/docs";

/* An in-memory `/agent/v1`: just enough of the server's behaviour (scopes, revisions, `baseRev`
   conflicts, leases, drafts) for the CLI's commands to run end to end through the real SDK. */

type Json = Record<string, any>;

export const KEY = `rmk_${"a".repeat(43)}`;
export const BASE = "https://fake.convex.site";

export type Call = {
  url: string;
  route: string;
  body: Json;
  authorization: string | null;
  client: string | null;
};

type FakeIssue = {
  issue: Json;
  description: { doc: Json; bodyRev: number } | null;
  activity: Json[];
  comments: Json[];
  holder: Json | null;
  leaseToken: string | null;
};

type FakeDoc = {
  doc: Json;
  bodyRev: number;
  content: Json | null;
  /** A live session's text while it is ahead of `content`. */
  sessionContent?: Json;
};

const STATUSES = [
  { id: "st-backlog", name: "Backlog", category: "backlog" },
  { id: "st-todo", name: "Todo", category: "unstarted" },
  { id: "st-spec", name: "Spec Review", category: "unstarted" },
  { id: "st-progress", name: "In Progress", category: "started" },
  { id: "st-review", name: "In Review", category: "review" },
  { id: "st-done", name: "Done", category: "completed" },
  { id: "st-canceled", name: "Canceled", category: "canceled" },
];

export type FakeServerOptions = {
  baseUrl?: string;
  /** Alias of `baseUrl`. */
  url?: string;
  workspace?: { id?: string; name?: string; slug?: string; issuePrefix?: string };
  teams?: readonly string[];
};

export class FakeServer {
  readonly baseUrl: string;
  workspace: { id: string; name: string; slug: string; issuePrefix: string };
  validKeys = new Set<string>([KEY]);
  scopes: string[] = [
    "read",
    "drafts:write",
    "publish",
    "lease",
    "workflow:write",
    "structure:write",
    "people:import",
  ];
  members: Array<{ id: string; displayName: string; email: string }> = [
    { id: "member-ana", displayName: "Ana", email: "ana@acme.example" },
  ];
  importedIssues = new Map<string, Json & { teamKey: string; personId?: string }>();
  importedPeople = new Map<string, { externalId: string; name: string; email: string }>();
  /** The team keys this key covers, as `agent.whoami` reports them. */
  coveredTeams: string[];
  keyExpiresAt: number | undefined;
  now = Date.UTC(2026, 11, 17, 10, 0, 0);
  calls: Call[] = [];
  agent = { id: "agent-1", name: "Claude" };
  issues = new Map<string, FakeIssue>();
  docs = new Map<string, FakeDoc>();
  changesets = new Set<string>();
  teamStatuses = new Map<string, Array<Json>>();
  /** The document `workflow.get` answers with. */
  workflowDocument: Json = {
    statuses: STATUSES.map(({ name, category }) => ({ name, category })),
    rules: [],
    unlinkedRepoRules: [],
  };
  /** The changes `workflow.apply` answers with, dry run or not. */
  workflowChanges: Json[] = [];
  /** The projects `projects.list` and the context return, by team key. */
  teamProjects = new Map<string, Array<{ id: string; name: string; scopeKey: string }>>([
    ["CORE", [{ id: "pr-importer", name: "Importer", scopeKey: "team:team-core" }]],
  ]);
  teamLabels = new Map<
    string,
    Array<{ id: string; name: string; color: string; scopeKey: string }>
  >();
  createdTeams = new Map<string, string>();
  /** The operations `drafts.create` appended, by changeset id. */
  proposals = new Map<string, Array<Record<string, any>>>();
  missingRoutes = new Set<string>();
  extraRoutes: Array<{ name: string; scope: string; summary: string }> = [];
  /** `false` answers like a server from before `replayed`, `deleted` and `labels.create`. */
  reportsReplays = true;
  /** How many live issues and comments the workspace takes before it refuses the next one. */
  issueCap: number | undefined;
  commentCap: number | undefined;
  private created = { issues: 0, comments: 0 };
  /** A canned answer for the next call of a route. */
  failOnce = new Map<string, Response>();
  /** Answers a live merge like a server from before `content` came back with it. */
  omitMergedContent = false;
  /** Runs between a live merge and its answer: what happens in the session before the next read. */
  afterLiveMerge?: (key: string) => void;
  /** The answer of every doc write by `operationId`, so a retry replays instead of writing twice. */
  private replays = new Map<string, unknown>();
  private seq = 0;
  private issueNumber = 10;
  private docNumber = 2;

  constructor(
    options: FakeServerOptions | string = {},
    workspace?: NonNullable<FakeServerOptions["workspace"]>,
    teams?: readonly string[],
  ) {
    const config: FakeServerOptions =
      typeof options === "string"
        ? {
            baseUrl: options,
            ...(workspace === undefined ? {} : { workspace }),
            ...(teams === undefined ? {} : { teams }),
          }
        : options;
    this.baseUrl = config.baseUrl ?? config.url ?? BASE;
    this.workspace = {
      id: config.workspace?.id ?? "ws-1",
      name: config.workspace?.name ?? "Acme",
      slug: config.workspace?.slug ?? "acme",
      issuePrefix: config.workspace?.issuePrefix ?? "RMK",
    };
    this.coveredTeams = [...(config.teams ?? ["CORE", "WEB"])];
    for (const key of new Set([...this.coveredTeams, "CORE", "WEB"])) {
      this.teamStatuses.set(
        key,
        key === "CORE" ? STATUSES.map((status, position) => ({ ...status, position })) : [],
      );
    }
    this.addIssue({ title: "Fix login", description: "Users cannot log in." });
    this.addDoc({ title: "Login design", markdown: "# Login\n\nUse OAuth." });
  }

  get url(): string {
    return this.baseUrl;
  }

  private teamName(key: string): string {
    return this.createdTeams.get(key) ?? (key === "CORE" ? "Core" : key === "WEB" ? "Web" : key);
  }

  private teamId(key: string): string {
    return `team-${key.toLowerCase()}`;
  }

  private primaryTeamKey(): string {
    if (this.coveredTeams.includes("CORE")) return "CORE";
    return this.coveredTeams[0] ?? "CORE";
  }

  readonly fetch: FetchLike = async (url, init) => {
    const route = url.split("/agent/v1/")[1] ?? "";
    const headers = new Headers(init.headers as Record<string, string>);
    const body = init.body === undefined ? {} : (JSON.parse(init.body as string) as Json);
    this.calls.push({
      url,
      route,
      body,
      authorization: headers.get("authorization"),
      client: headers.get("rumik-client"),
    });
    const canned = this.failOnce.get(route);
    if (canned !== undefined) {
      this.failOnce.delete(route);
      return canned;
    }
    const auth = headers.get("authorization");
    if (
      auth === null ||
      !auth.startsWith("Bearer ") ||
      !this.validKeys.has(auth.slice("Bearer ".length))
    ) {
      return this.error(401, "UNAUTHENTICATED", "The API key is not valid.");
    }
    const spec = this.missingRoutes.has(route) ? undefined : ROUTES[route as RouteName];
    if (spec === undefined) return this.error(404, "NOT_FOUND", `No route ${route}.`);
    if (spec.scope !== "any") {
      const needed = Array.isArray(spec.scope) ? spec.scope : [spec.scope];
      if (!needed.some((scope) => this.scopes.includes(scope))) {
        return this.error(403, "FORBIDDEN", `The key needs the ${needed.join(" or ")} scope.`, {
          reason: "scope",
        });
      }
    }
    try {
      return this.ok(this.handle(route, body));
    } catch (error) {
      if (error instanceof Response) return error;
      throw error;
    }
  };

  // ---- helpers for tests -----------------------------------------------------------------

  calledRoutes(): string[] {
    return this.calls.map((call) => call.route);
  }

  callsTo(route: string): Call[] {
    return this.calls.filter((call) => call.route === route);
  }

  addIssue(input: {
    title: string;
    description?: string;
    statusId?: string;
    priority?: number;
  }): string {
    const number = ++this.issueNumber;
    const key = `CORE-${number}`;
    this.issues.set(key, {
      issue: {
        id: `iss-${number}`,
        key,
        number,
        title: input.title,
        scopeKey: `team:${this.teamId(this.primaryTeamKey())}`,
        statusId: input.statusId ?? "st-todo",
        priority: input.priority ?? 0,
        labelIds: [],
        rev: 1,
      },
      description:
        input.description === undefined
          ? null
          : { doc: parseMarkdown(input.description, "description").content, bodyRev: 1 },
      activity: [],
      comments: [],
      holder: null,
      leaseToken: null,
    });
    return key;
  }

  /** Another agent holds a live lease on the issue; the status is unchanged. */
  holdLease(key: string): void {
    const row = this.row(key);
    row.holder = {
      agentId: "agent-other",
      agentName: "Other",
      expiresAt: this.now + 15 * 60_000,
    };
    row.leaseToken = "held-elsewhere";
  }

  deleteIssue(key: string, options: { purge?: boolean } = {}): void {
    const row = this.row(key);
    if (options.purge === true) this.issues.delete(key);
    else row.issue.deletedAt = row.issue.archivedAt = this.now;
  }

  /** Someone else saves a new body: the revision moves on. */
  editDoc(key: string, markdown: string): void {
    const row = this.docRow(key);
    row.content = parseMarkdown(markdown, "body").content;
    row.bodyRev += 1;
    delete row.sessionContent;
  }

  /** People type in the live session; `docs.get` does not show it until {@link materialize}. */
  typeLive(key: string, markdown: string): void {
    const row = this.docRow(key);
    row.doc.live = true;
    row.sessionContent = parseMarkdown(markdown, "body").content;
  }

  /** The session writes its text into the stored body. */
  materialize(key: string): void {
    const row = this.docRow(key);
    if (row.sessionContent === undefined) return;
    row.content = row.sessionContent;
    row.bodyRev += 1;
    delete row.sessionContent;
  }

  addDoc(input: { title: string; markdown?: string; scopeKey?: string }): string {
    const number = ++this.docNumber;
    const key = `DOC-${number}`;
    this.docs.set(key, {
      doc: this.docView(
        key,
        number,
        input.title,
        input.scopeKey ?? `team:${this.teamId(this.primaryTeamKey())}`,
      ),
      bodyRev: 1,
      content: input.markdown === undefined ? null : parseMarkdown(input.markdown, "body").content,
    });
    return key;
  }

  /** Somebody else (a person) changes an issue: bumps `rev`, writes an activity entry. */
  humanEdit(key: string, patch: Json, description?: string): void {
    const row = this.row(key);
    this.now += 60_000;
    Object.assign(row.issue, patch);
    row.issue.rev += 1;
    const logged: Json = { ...patch };
    if (description !== undefined) {
      row.description = {
        doc: parseMarkdown(description, "description").content,
        bodyRev: (row.description?.bodyRev ?? 0) + 1,
      };
      logged.bodyRev = row.description.bodyRev;
    }
    row.activity.push({
      seq: ++this.seq,
      rev: row.issue.rev,
      kind: "update",
      actor: { kind: "member", id: "member-bob", name: "Bob" },
      patch: logged,
      createdAt: this.now,
    });
  }

  humanComment(key: string, body: string): string {
    const row = this.row(key);
    this.now += 30_000;
    const id = `c-${++this.seq}`;
    row.comments.push({
      id,
      rootId: row.issue.id,
      body,
      author: { kind: "member", id: "member-bob" },
      createdAt: this.now,
    });
    return id;
  }

  // ---- routes ----------------------------------------------------------------------------

  private ok(data: unknown): Response {
    return new Response(JSON.stringify({ data }), { status: 200 });
  }

  private error(status: number, code: string, message: string, data: Json = {}): Response {
    return new Response(JSON.stringify({ error: { code, message, data } }), { status });
  }

  private row(key: string): FakeIssue {
    const row = this.issues.get(key);
    if (row === undefined) throw this.error(404, "NOT_FOUND", `No issue ${key}.`);
    return row;
  }

  private docIdOf(key: unknown): string {
    const row = this.docs.get(String(key));
    if (row === undefined) throw this.error(404, "NOT_FOUND", "Document not found");
    return `doc-${row.doc.number}`;
  }

  private linkDocs(row: FakeIssue, docKeys: unknown, docIds: unknown, specSent: boolean): void {
    if (docKeys !== undefined && docIds !== undefined) {
      throw this.error(400, "VALIDATION", "Send docIds or docKeys, not both.", {
        field: "docKeys",
      });
    }
    const ids = (docKeys as string[] | undefined)?.map((key) => this.docIdOf(key)) ?? docIds;
    if (ids === undefined) return;
    if (specSent && (ids as string[]).includes(row.issue.specDocId)) {
      throw this.error(400, "VALIDATION", "docIds cannot contain specDocId", { field: "docIds" });
    }
    row.issue.docIds = [...new Set(ids as string[])];
    this.dropSpecFromDocs(row);
  }

  private dropSpecFromDocs(row: FakeIssue): void {
    const ids = ((row.issue.docIds ?? []) as string[]).filter((id) => id !== row.issue.specDocId);
    if (ids.length === 0) delete row.issue.docIds;
    else row.issue.docIds = ids;
  }

  private linkedDocs(row: FakeIssue): { docs?: Array<{ id: string; key: string }> } {
    const docs = [row.issue.specDocId, ...(row.issue.docIds ?? [])].flatMap((id) => {
      const found = [...this.docs.values()].find((doc) => `doc-${doc.doc.number}` === id);
      return found === undefined ? [] : [{ id: String(id), key: String(found.doc.key) }];
    });
    return docs.length === 0 ? {} : { docs };
  }

  private docRow(key: string): FakeDoc {
    const row = this.docs.get(key);
    if (row === undefined) throw this.error(404, "NOT_FOUND", `No document ${key}.`);
    return row;
  }

  private docView(key: string, number: number, title: string, scopeKey: string): Json {
    return {
      id: `doc-${number}`,
      key,
      number,
      title,
      scopeKey,
      rev: 1,
      status: "draft",
      tags: [],
      access: "edit",
      live: false,
      ...(scopeKey.startsWith("team:") ? { teamKey: this.primaryTeamKey() } : {}),
    };
  }

  private teamCheck(teamKey: unknown): void {
    if (typeof teamKey !== "string" || !this.coveredTeams.includes(teamKey))
      throw this.error(404, "NOT_FOUND", "No such team.");
  }

  private branch(row: FakeIssue): string {
    return `${row.issue.key.toLowerCase()}-${row.issue.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  }

  private labelsOf(teamKey: string): Array<{ id: string; name: string; scopeKey: string }> {
    const seeded =
      teamKey === "CORE"
        ? [
            { id: "lb-bug", name: "Bug", scopeKey: "team:team-core" },
            { id: "lb-api", name: "API", scopeKey: "team:team-core" },
          ]
        : [];
    return [...seeded, ...(this.teamLabels.get(teamKey) ?? [])];
  }

  private context(): Json {
    return {
      workspace: {
        labels: [{ id: "lb-customer", name: "Customer", scopeKey: "ws" }],
        projects: [],
      },
      teams: this.coveredTeams.map((teamKey) => ({
        teamKey,
        teamId: this.teamId(teamKey),
        statuses: (this.teamStatuses.get(teamKey) ?? []).map((status) => ({
          id: status.id,
          name: status.name,
          category: status.category,
        })),
        labels: this.labelsOf(teamKey),
        projects: this.teamProjects.get(teamKey) ?? [],
      })),
    };
  }

  private issueById(issueId: unknown): FakeIssue | undefined {
    return [...this.issues.values()].find((row) => row.issue.id === issueId);
  }

  private dropUnlinked(personId: string): boolean {
    if ([...this.importedIssues.values()].some((link) => link.personId === personId)) return false;
    return this.importedPeople.delete(personId);
  }

  private linksOf(teamKey: string, personId?: unknown) {
    return [...this.importedIssues.values()].filter(
      (link) =>
        link.teamKey === teamKey &&
        link.personId !== undefined &&
        (personId === undefined || link.personId === personId),
    );
  }

  private catalog(): Json[] {
    const table = Object.entries(ROUTES)
      .filter(([name]) => !this.missingRoutes.has(name))
      .map(([name, spec]) => ({
        name,
        kind: spec.kind,
        scope: spec.scope as string | readonly string[],
        summary: `Summary of ${name}.`,
      }));
    const extra = this.extraRoutes.map((route) => ({ ...route, kind: "write" }));
    return [...table, ...extra].map((route) => ({
      ...route,
      path: `/agent/v1/${route.name}`,
      args: [],
      maxBodyBytes: 65_536,
      callable:
        route.scope === "any" ||
        [route.scope].flat().some((scope) => this.scopes.includes(scope as string)),
    }));
  }

  private handle(route: string, body: Json): unknown {
    switch (route) {
      case "agent.catalog":
        return { routes: this.catalog() };
      case "import.record": {
        this.teamCheck(body.teamKey);
        const people = (body.people ?? []) as Array<{
          externalId: string;
          name: string;
          email: string;
        }>;
        if (people.length > 0 && !this.scopes.includes("people:import")) {
          throw this.error(403, "FORBIDDEN", "The key needs the people:import scope.", {
            reason: "scope",
          });
        }
        const issues = body.issues as Json[];
        const teamOf = new Map<string, string>();
        issues.forEach((issue, index) => {
          const scopeKey = this.issueById(issue.issueId)?.issue.scopeKey;
          const teamKey = this.coveredTeams.find((key) => scopeKey === `team:${this.teamId(key)}`);
          if (teamKey === undefined) {
            throw this.error(404, "NOT_FOUND", "No such issue.", {
              field: `issues[${index}].issueId`,
            });
          }
          teamOf.set(String(issue.issueId), teamKey);
        });
        const ids = new Map<string, string>();
        for (const person of people) {
          const found = [...this.importedPeople].find(
            ([, row]) => row.externalId === person.externalId,
          );
          const personId = found?.[0] ?? `person-${(this.seq += 1)}`;
          this.importedPeople.set(personId, { ...person, email: person.email.toLowerCase() });
          ids.set(person.externalId, personId);
        }
        for (const { personExternalId, ...issue } of issues) {
          const personId = ids.get(personExternalId);
          this.importedIssues.set(String(issue.issueId), {
            ...issue,
            teamKey: teamOf.get(String(issue.issueId))!,
            ...(personId === undefined ? {} : { personId }),
          });
        }
        return { recorded: issues.length, people: people.length };
      }
      case "import.people": {
        this.teamCheck(body.teamKey);
        const counts = new Map<string, number>();
        for (const link of this.linksOf(String(body.teamKey))) {
          counts.set(link.personId!, (counts.get(link.personId!) ?? 0) + 1);
        }
        return {
          people: [...counts].map(([personId, issueCount]) => {
            const person = this.importedPeople.get(personId)!;
            const member = this.members.find((row) => row.email.toLowerCase() === person.email);
            return {
              personId,
              name: person.name,
              issueCount,
              ...(member === undefined
                ? {}
                : { member: { id: member.id, displayName: member.displayName } }),
            };
          }),
        };
      }
      case "import.assign": {
        this.teamCheck(body.teamKey);
        if (!this.members.some((member) => member.id === body.memberId)) {
          throw this.error(400, "VALIDATION", "The assignee cannot read this team", {
            field: "assigneeMemberId",
          });
        }
        let assigned = 0;
        let kept = 0;
        for (const link of this.linksOf(String(body.teamKey), body.personId)) {
          const row = this.issueById(link.issueId);
          if (row?.issue.assigneeMemberId === undefined && row !== undefined) {
            row.issue.assigneeMemberId = body.memberId;
            row.issue.rev += 1;
            assigned += 1;
          } else {
            kept += 1;
          }
          delete link.personId;
        }
        this.dropUnlinked(String(body.personId));
        return { assigned, kept, skipped: 0, more: false };
      }
      case "import.forget": {
        this.teamCheck(body.teamKey);
        const links = this.linksOf(String(body.teamKey), body.personId);
        const touched = new Set(links.map((link) => link.personId!));
        for (const link of links) delete link.personId;
        const people = [...touched].filter((personId) => this.dropUnlinked(personId)).length;
        return { issues: links.length, people, more: false };
      }
      case "agent.whoami": {
        const whoami: Json = {
          agent: this.agent,
          delegator: { id: "member-ana", displayName: "Ana" },
          workspace: this.workspace,
          scopes: this.scopes,
          personalScope: false,
          teams: this.coveredTeams.map((key) => ({
            id: this.teamId(key),
            key,
            name: this.teamName(key),
          })),
          ...(this.keyExpiresAt === undefined ? {} : { keyExpiresAt: this.keyExpiresAt }),
        };
        if (body.includeContext === true) {
          if (!this.scopes.includes("read")) {
            throw this.error(403, "FORBIDDEN", "Context needs the read scope.", {
              reason: "scope",
            });
          }
          whoami.context = this.context();
        }
        return whoami;
      }
      case "labels.create": {
        this.teamCheck(body.teamKey);
        const teamKey = String(body.teamKey);
        const name = String(body.name).trim();
        const scopeKey = `team:${this.teamId(teamKey)}`;
        const replay = this.replays.get(`label:${body.operationId}`);
        if (replay !== undefined) return replay;
        const existing = [...this.labelsOf(teamKey), ...this.context().workspace.labels].find(
          (row: Json) => row.name.toLowerCase() === name.toLowerCase(),
        ) as Json | undefined;
        if (existing !== undefined) {
          const { id, color = "#808080", ...rest } = existing;
          return { labelId: id, ...rest, color, created: false };
        }
        const row = {
          id: `lb-${(this.seq += 1)}`,
          name,
          color: (body.color as string | undefined) ?? "#808080",
          scopeKey,
        };
        this.teamLabels.set(teamKey, [...(this.teamLabels.get(teamKey) ?? []), row]);
        const { id, ...rest } = row;
        const answer = { labelId: id, ...rest, created: true };
        this.replays.set(`label:${body.operationId}`, answer);
        return answer;
      }
      case "teams.create": {
        const replay = this.replays.get(`team:${body.operationId}`);
        if (replay !== undefined) return replay;
        const key = String(body.key);
        const name = String(body.name).trim();
        if (this.teamStatuses.has(key)) {
          throw this.error(409, "CONFLICT", "Team key is already taken", { field: "key" });
        }
        this.createdTeams.set(key, name);
        this.coveredTeams.push(key);
        this.teamStatuses.set(
          key,
          STATUSES.map((status, position) => ({
            ...status,
            id: `${status.id}-${key.toLowerCase()}`,
            position,
          })),
        );
        const answer = { teamId: this.teamId(key), name, key };
        this.replays.set(`team:${body.operationId}`, answer);
        return answer;
      }
      case "projects.list": {
        this.teamCheck(body.teamKey);
        return { projects: this.teamProjects.get(body.teamKey as string) ?? [] };
      }
      case "projects.create": {
        this.teamCheck(body.teamKey);
        const teamKey = String(body.teamKey);
        const name = String(body.name).trim();
        const rows = this.teamProjects.get(teamKey) ?? [];
        const existing = rows.find((row) => row.name.toLowerCase() === name.toLowerCase());
        if (existing !== undefined) {
          const { id, ...rest } = existing;
          return { projectId: id, ...rest, created: false };
        }
        const row = {
          id: `pr-${(this.seq += 1)}`,
          name,
          scopeKey: `team:${this.teamId(teamKey)}`,
        };
        this.teamProjects.set(teamKey, [...rows, row]);
        return { projectId: row.id, name, scopeKey: row.scopeKey, created: true };
      }
      case "issues.list": {
        this.teamCheck(body.teamKey);
        const teamKey = String(body.teamKey);
        if (body.statusId !== undefined && body.statusCategory !== undefined) {
          throw this.error(400, "VALIDATION", "Send statusId or statusCategory, not both.", {
            field: "statusId",
          });
        }
        const statuses = this.teamStatuses.get(teamKey) ?? [];
        if (
          body.statusId !== undefined &&
          !statuses.some((status) => status.id === body.statusId)
        ) {
          throw this.error(400, "VALIDATION", "The status does not exist.", {
            field: "statusId",
          });
        }
        const teamScope = `team:${this.teamId(teamKey)}`;
        const all = [...this.issues.values()]
          .map((row) => row.issue)
          .filter((issue) => issue.scopeKey === teamScope);
        const statusOf = (id: string) => statuses.find((s) => s.id === id)?.category;
        const filtered = all
          .filter((issue) => body.statusId === undefined || issue.statusId === body.statusId)
          .filter(
            (issue) =>
              body.statusCategory === undefined || statusOf(issue.statusId) === body.statusCategory,
          )
          .filter(
            (issue) =>
              body.text === undefined ||
              issue.title.toLowerCase().includes(String(body.text).toLowerCase()),
          );
        const limit = (body.limit as number | undefined) ?? 50;
        const start = body.cursor === undefined ? 0 : Number(body.cursor);
        const page = filtered.slice(start, start + limit);
        return {
          issues: page,
          nextCursor: start + limit < filtered.length ? String(start + limit) : null,
        };
      }
      case "issues.get": {
        const row = this.row(body.key);
        return {
          issue: row.issue,
          lease:
            row.holder === null
              ? null
              : { id: `lease-${row.issue.id}`, issueId: row.issue.id, rev: 1, holder: row.holder },
          description: row.description,
          branchName: this.branch(row),
          ...this.linkedDocs(row),
        };
      }
      case "issues.activity": {
        const row = this.row(body.key);
        const since = (body.sinceRev as number | undefined) ?? -1;
        const limit = (body.limit as number | undefined) ?? 50;
        const matching = row.activity
          .filter((entry) => entry.rev > since)
          .sort((a, b) => b.rev - a.rev);
        return { activity: matching.slice(0, limit), truncated: matching.length > limit };
      }
      case "issues.create": {
        this.teamCheck(body.teamKey);
        const replay = this.replays.get(`issue:${body.operationId}`) as Json | undefined;
        if (replay !== undefined) {
          const row = replay.draft === true ? undefined : this.issues.get(String(replay.key));
          const gone =
            replay.draft !== true && (row === undefined || row.issue.deletedAt !== undefined);
          if (!this.reportsReplays) return replay;
          return { ...replay, replayed: true, ...(gone ? { deleted: true } : {}) };
        }
        if (!this.scopes.includes("publish")) {
          const changesetId = `cs-${++this.seq}`;
          this.changesets.add(changesetId);
          const draft = { draft: true, changesetId };
          this.replays.set(`issue:${body.operationId}`, draft);
          return draft;
        }
        if (this.issueCap !== undefined && this.created.issues >= this.issueCap) {
          throw this.error(403, "TRIAL_LIMIT_REACHED", "The workspace reached its issue limit.", {
            resource: "issues",
          });
        }
        this.created.issues += 1;
        const key = this.addIssue({ title: body.title, statusId: body.statusId });
        const row = this.row(key);
        if (typeof body.issueId === "string") row.issue.id = body.issueId;
        row.issue.priority = body.priority ?? 0;
        row.issue.labelIds = body.labelIds ?? [];
        for (const name of ["projectId", "estimate", "startDate", "dueDate", "parentIssueId"]) {
          if (body[name] !== undefined) row.issue[name] = body[name];
        }
        if (body.specDocKey !== undefined) row.issue.specDocId = this.docIdOf(body.specDocKey);
        this.linkDocs(row, body.docKeys, body.docIds, body.specDocKey !== undefined);
        if (body.descriptionJson !== undefined) {
          row.description = { doc: JSON.parse(body.descriptionJson), bodyRev: 1 };
        }
        const answer = { draft: false, issueId: row.issue.id, number: row.issue.number, key };
        this.replays.set(`issue:${body.operationId}`, answer);
        return answer;
      }
      case "issues.update": {
        const row = this.row(body.key);
        const patch = (body.patch ?? {}) as Json;
        const logged: Json = {};
        if (body.body !== undefined) {
          const current = row.description?.bodyRev ?? 0;
          if (body.body.baseRev !== current) {
            throw this.error(409, "CONFLICT", "The description changed since you read it.", {
              currentRev: current,
            });
          }
        }
        for (const [name, value] of Object.entries(patch)) {
          if (name === "specDocKey") {
            row.issue.specDocId = value === null ? undefined : this.docIdOf(value);
            logged.specDocId = row.issue.specDocId ?? null;
            this.dropSpecFromDocs(row);
          } else if (name === "docKeys" || name === "docIds") {
            this.linkDocs(row, patch.docKeys, patch.docIds, patch.specDocKey !== undefined);
            logged.docIds = row.issue.docIds ?? null;
          } else {
            row.issue[name] = value;
            logged[name] = value;
          }
        }
        let bodyRev: number | undefined;
        if (body.body !== undefined) {
          bodyRev = (row.description?.bodyRev ?? 0) + 1;
          row.description = { doc: body.body.content, bodyRev };
          logged.bodyRev = bodyRev;
        }
        row.issue.rev += 1;
        this.now += 1_000;
        row.activity.push({
          seq: ++this.seq,
          rev: row.issue.rev,
          kind: "update",
          actor: { kind: "agent", id: this.agent.id, name: this.agent.name },
          patch: logged,
          createdAt: this.now,
        });
        return { rev: row.issue.rev, ...(bodyRev === undefined ? {} : { bodyRev }) };
      }
      case "issues.start": {
        const row = this.row(body.key);
        const replay = this.replays.get(`start:${body.operationId}`);
        if (replay !== undefined) return replay;
        if (
          row.holder !== null &&
          row.holder.expiresAt > this.now &&
          row.leaseToken !== body.leaseToken
        ) {
          throw this.error(409, "CONFLICT", "Another agent holds the lease.", { reason: "leased" });
        }
        if (body.ifStatusId !== undefined && row.issue.statusId !== body.ifStatusId) {
          throw this.error(409, "CONFLICT", "The issue is no longer in that status.", {
            reason: "status",
          });
        }
        const started = (this.teamStatuses.get("CORE") ?? []).find(
          (s) => s.category === "started",
        )!;
        if (row.issue.statusId !== started.id) {
          row.issue.statusId = started.id;
          row.issue.rev += 1;
          row.activity.push({
            seq: ++this.seq,
            rev: row.issue.rev,
            kind: "update",
            actor: { kind: "agent", id: this.agent.id, name: this.agent.name },
            patch: { statusId: started.id },
            createdAt: this.now,
          });
        }
        row.leaseToken = body.leaseToken;
        row.holder = {
          agentId: this.agent.id,
          agentName: this.agent.name,
          expiresAt: this.now + ((body.ttlMinutes as number | undefined) ?? 15) * 60_000,
          ...(body.runUrl === undefined ? {} : { runUrl: body.runUrl }),
        };
        const answer = {
          issue: row.issue,
          branchName: this.branch(row),
          lease: { id: `lease-${row.issue.id}`, issueId: row.issue.id, rev: 1, holder: row.holder },
        };
        this.replays.set(`start:${body.operationId}`, answer);
        return answer;
      }
      case "leases.renew":
      case "leases.release": {
        const row = this.row(body.key);
        if (row.leaseToken !== body.leaseToken || row.holder === null) {
          throw this.error(403, "FORBIDDEN", "This lease token does not hold the lease.", {
            reason: "lease",
          });
        }
        if (route === "leases.renew") {
          row.holder.expiresAt =
            this.now + ((body.ttlMinutes as number | undefined) ?? 15) * 60_000;
        } else {
          row.holder = null;
          row.leaseToken = null;
        }
        return {
          lease: { id: `lease-${row.issue.id}`, issueId: row.issue.id, rev: 2, holder: row.holder },
        };
      }
      case "comments.list": {
        return { comments: this.row(body.key).comments };
      }
      case "comments.create": {
        const row = this.row(body.key);
        const replay = this.replays.get(`comment:${body.operationId}`);
        if (replay !== undefined) return replay;
        if (this.commentCap !== undefined && this.created.comments >= this.commentCap) {
          throw this.error(403, "QUOTA_EXCEEDED", "The write quota is used up.");
        }
        this.created.comments += 1;
        this.now += 1_000;
        const id = `c-${++this.seq}`;
        row.comments.push({
          id,
          rootId: row.issue.id,
          body: body.body,
          author: { kind: "agent", id: this.agent.id },
          createdAt: this.now,
          ...(body.parentCommentId === undefined ? {} : { parentCommentId: body.parentCommentId }),
        });
        const answer = { commentId: id };
        this.replays.set(`comment:${body.operationId}`, answer);
        return answer;
      }
      case "drafts.create": {
        const replay = this.replays.get(`draft:${body.operationId}`);
        if (replay !== undefined) return replay;
        this.changesets.add(body.changesetId);
        const ops = this.proposals.get(body.changesetId) ?? [];
        ops.push(body.op);
        this.proposals.set(body.changesetId, ops);
        const answer = { changesetId: body.changesetId, opCount: ops.length };
        this.replays.set(`draft:${body.operationId}`, answer);
        return answer;
      }
      case "drafts.publish": {
        if (!this.changesets.has(body.changesetId))
          throw this.error(404, "NOT_FOUND", "No such changeset.");
        this.changesets.delete(body.changesetId);
        return { published: true, changesetId: body.changesetId };
      }
      case "workflow.get": {
        this.teamCheck(body.teamKey);
        return this.workflowDocument;
      }
      case "workflow.apply": {
        this.teamCheck(body.teamKey);
        return { changes: this.workflowChanges };
      }
      case "docs.list": {
        const all = [...this.docs.values()].map((row) => row.doc);
        const docs =
          body.teamKey === undefined
            ? all
            : (
                this.teamCheck(body.teamKey),
                all.filter((d) => d.scopeKey === `team:${this.teamId(String(body.teamKey))}`)
              );
        return { docs, nextCursor: null };
      }
      case "docs.get": {
        const row = this.docRow(body.key);
        return { doc: row.doc, bodyRev: row.bodyRev, content: row.content, links: [] };
      }
      case "docs.create": {
        const replay = this.replays.get(`create:${body.operationId}`);
        if (replay !== undefined) return replay;
        const publishes = this.scopes.includes("publish");
        const key = this.addDoc({
          title: body.title,
          scopeKey:
            publishes && body.teamKey !== undefined
              ? `team:${this.teamId(String(body.teamKey))}`
              : "user:member-ana",
        });
        const row = this.docRow(key);
        if (typeof body.docId === "string") row.doc.id = body.docId;
        if (body.tags !== undefined) row.doc.tags = body.tags;
        if (body.status !== undefined) row.doc.status = body.status;
        if (body.body !== undefined) row.content = body.body.content;
        const answer = {
          draft: !publishes,
          docId: row.doc.id,
          number: row.doc.number,
          key,
          bodyRev: row.bodyRev,
        };
        this.replays.set(`create:${body.operationId}`, answer);
        return answer;
      }
      case "docs.update": {
        const replay = this.replays.get(`update:${body.operationId}`);
        if (replay !== undefined) return replay;
        const row = this.docRow(body.key);
        let merged: unknown;
        if (body.body !== undefined && row.doc.editMode === "publish") {
          throw this.error(403, "FORBIDDEN", "This document needs a person to publish changes", {
            reason: "PUBLISH_MODE",
          });
        }
        if (body.body !== undefined) {
          if (row.doc.live) {
            // A live editing session: the server merges three ways over the session's text and
            // refuses a clash. The stored body and its revision wait for materialization.
            const outcome = mergeDocuments(
              body.body.baseContent ?? row.content,
              body.body.content,
              row.sessionContent ?? row.content,
            );
            if (outcome.status === "conflict") {
              throw this.error(409, "CONFLICT", "The edit overlaps the live document.", {
                reason: "MERGE_CONFLICT",
              });
            }
            row.sessionContent = outcome.content;
            merged = outcome.content;
          } else {
            if (body.body.baseBodyRev !== row.bodyRev) {
              throw this.error(409, "CONFLICT", "The body changed since you read it.", {
                currentRev: row.bodyRev,
              });
            }
            row.content = body.body.content;
            row.bodyRev += 1;
          }
        }
        Object.assign(row.doc, body.patch ?? {});
        row.doc.rev += 1;
        if (merged !== undefined) {
          // Not recorded for replay, like the real merge path.
          this.afterLiveMerge?.(body.key);
          return {
            rev: row.doc.rev,
            merged: true,
            ...(this.omitMergedContent ? {} : { content: merged }),
          };
        }
        const answer = {
          rev: row.doc.rev,
          ...(body.body === undefined ? {} : { bodyRev: row.bodyRev }),
        };
        this.replays.set(`update:${body.operationId}`, answer);
        return answer;
      }
      case "docs.publish": {
        const row = this.docRow(body.key);
        const teamKey = String(body.teamKey ?? this.primaryTeamKey());
        row.doc.scopeKey = `team:${this.teamId(teamKey)}`;
        row.doc.teamKey = teamKey;
        row.doc.rev += 1;
        return { rev: row.doc.rev, otEpoch: 0 };
      }
      default:
        throw this.error(404, "NOT_FOUND", `The fake server has no ${route}.`);
    }
  }
}
