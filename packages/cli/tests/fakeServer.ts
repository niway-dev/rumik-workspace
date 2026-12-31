import { ROUTES, parseMarkdown, type FetchLike, type RouteName } from "@rumik/agent-sdk";
import { mergeDocuments } from "@rumik/domain/docs";
import { RULE_TRIGGERS, validateBranchGlob } from "@rumik/domain/git";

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
  { id: "st-progress", name: "In Progress", category: "started" },
  { id: "st-review", name: "In Review", category: "review" },
  { id: "st-done", name: "Done", category: "completed" },
];

export class FakeServer {
  validKeys = new Set<string>([KEY]);
  scopes: string[] = ["read", "drafts:write", "publish", "lease", "workflow:write"];
  keyExpiresAt: number | undefined;
  now = Date.UTC(2026, 11, 17, 10, 0, 0);
  calls: Call[] = [];
  agent = { id: "agent-1", name: "Claude" };
  issues = new Map<string, FakeIssue>();
  docs = new Map<string, FakeDoc>();
  changesets = new Set<string>();
  teamStatuses = new Map<string, Array<Json>>([
    ["CORE", STATUSES.map((status, position) => ({ ...status, position }))],
    ["WEB", []],
  ]);
  teamRules = new Map<string, Array<Json>>([
    ["CORE", []],
    ["WEB", []],
  ]);
  teamRepoLinks = new Map<string, Array<{ id: string; repoFullName: string }>>([
    ["CORE", []],
    ["WEB", []],
  ]);
  unlinkedRepoRules = new Map<string, Array<Json>>([
    ["CORE", []],
    ["WEB", []],
  ]);
  /** The operations `drafts.create` appended, by changeset id. */
  proposals = new Map<string, Array<Record<string, any>>>();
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

  constructor() {
    this.addIssue({ title: "Fix login", description: "Users cannot log in." });
    this.addDoc({ title: "Login design", markdown: "# Login\n\nUse OAuth." });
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
    const spec = ROUTES[route as RouteName];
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

  addIssue(input: { title: string; description?: string; statusId?: string }): string {
    const number = ++this.issueNumber;
    const key = `CORE-${number}`;
    this.issues.set(key, {
      issue: {
        id: `iss-${number}`,
        key,
        number,
        title: input.title,
        scopeKey: "team:team-core",
        statusId: input.statusId ?? "st-todo",
        priority: 0,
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
      doc: this.docView(key, number, input.title, input.scopeKey ?? "team:team-core"),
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
      ...(scopeKey.startsWith("team:") ? { teamKey: "CORE" } : {}),
    };
  }

  private teamCheck(teamKey: unknown): void {
    if (teamKey !== "CORE" && teamKey !== "WEB")
      throw this.error(404, "NOT_FOUND", "No such team.");
  }

  private branch(row: FakeIssue): string {
    return `${row.issue.key.toLowerCase()}-${row.issue.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  }

  private context(): Json {
    const statuses = (this.teamStatuses.get("CORE") ?? []).map((status) => ({
      id: status.id,
      name: status.name,
      category: status.category,
    }));
    return {
      workspace: {
        labels: [{ id: "lb-customer", name: "Customer", scopeKey: "ws" }],
        projects: [],
      },
      teams: [
        {
          teamKey: "CORE",
          teamId: "team-core",
          statuses,
          labels: [
            { id: "lb-bug", name: "Bug", scopeKey: "team:team-core" },
            { id: "lb-api", name: "API", scopeKey: "team:team-core" },
          ],
          projects: [{ id: "pr-importer", name: "Importer", scopeKey: "team:team-core" }],
        },
        { teamKey: "WEB", teamId: "team-web", statuses: [], labels: [], projects: [] },
      ],
    };
  }

  private ruleView(rule: Json): Json {
    return {
      on: rule.on,
      moveTo: rule.moveTo,
      ...(rule.repo === undefined ? {} : { repo: rule.repo }),
      ...(rule.branch === undefined ? {} : { branch: rule.branch }),
      ...(rule.allowBackward === true ? { allowBackward: true } : {}),
      ...(rule.enabled === false ? { enabled: false } : {}),
    };
  }

  private ruleIdentity(rule: Json): string {
    return JSON.stringify([
      rule.on,
      rule.moveTo ?? null,
      rule.repo ?? null,
      rule.branch ?? null,
      rule.allowBackward === true,
      rule.enabled !== false,
    ]);
  }

  private applyWorkflow(teamKey: string, rawDocument: unknown, dryRun: boolean): Json {
    const invalid = (message: string, field: string) =>
      this.error(400, "VALIDATION", message, { field });
    if (typeof rawDocument !== "object" || rawDocument === null || Array.isArray(rawDocument)) {
      throw invalid("document must be an object", "document");
    }
    const document = rawDocument as Json;
    const categories = ["backlog", "unstarted", "started", "review", "completed", "canceled"];
    const parsedStatuses: {
      name: string;
      category: string;
      renameFrom?: string;
    }[] = [];
    if (document.statuses !== undefined) {
      if (!Array.isArray(document.statuses)) throw invalid("statuses must be an array", "statuses");
      const seenNames = new Set<string>();
      const seenFrom = new Set<string>();
      document.statuses.forEach((entry: unknown, index: number) => {
        const field = `statuses[${index}]`;
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          throw invalid("Each status must be an object", field);
        }
        const row = entry as Json;
        if (typeof row.name !== "string") throw invalid("name must be a string", `${field}.name`);
        const name = row.name.trim();
        if (name === "" || name.length > 80) throw invalid("name is required", `${field}.name`);
        if (seenNames.has(name.toLowerCase()))
          throw invalid("Duplicate status name", `${field}.name`);
        seenNames.add(name.toLowerCase());
        if (typeof row.category !== "string" || !categories.includes(row.category)) {
          throw invalid("Unknown status category", `${field}.category`);
        }
        let renameFrom: string | undefined;
        if (row.renameFrom !== undefined) {
          if (typeof row.renameFrom !== "string") {
            throw invalid("renameFrom must be a string", `${field}.renameFrom`);
          }
          renameFrom = row.renameFrom.trim();
          if (renameFrom === "" || renameFrom.length > 80) {
            throw invalid("renameFrom is required", `${field}.renameFrom`);
          }
          if (seenFrom.has(renameFrom.toLowerCase())) {
            throw invalid("Duplicate renameFrom", `${field}.renameFrom`);
          }
          seenFrom.add(renameFrom.toLowerCase());
        }
        parsedStatuses.push({
          name,
          category: row.category,
          ...(renameFrom === undefined ? {} : { renameFrom }),
        });
      });
    }

    const working = (this.teamStatuses.get(teamKey) ?? [])
      .map((row) => ({ ...row }))
      .sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));
    const used = new Set<string>();
    const statusWrites: Json[] = [];
    let lastPosition: number | undefined;
    parsedStatuses.forEach((entry, index) => {
      const field = `statuses[${index}]`;
      const wanted = entry.name.toLowerCase();
      const byName = working.find((row) => String(row.name).toLowerCase() === wanted);
      if (byName !== undefined) {
        if (used.has(String(byName.id)))
          throw invalid("Status is listed more than once", `${field}.name`);
        if (byName.category !== entry.category) {
          throw invalid(`Status "${byName.name}" cannot change category`, `${field}.category`);
        }
        used.add(String(byName.id));
        lastPosition = Number(byName.position);
        return;
      }
      const source =
        entry.renameFrom === undefined
          ? undefined
          : working.find(
              (row) => String(row.name).toLowerCase() === entry.renameFrom!.toLowerCase(),
            );
      if (source !== undefined) {
        if (used.has(String(source.id))) {
          throw invalid("Status is listed more than once", `${field}.renameFrom`);
        }
        if (source.category !== entry.category) {
          throw invalid(`Status "${source.name}" cannot change category`, `${field}.category`);
        }
        used.add(String(source.id));
        const from = String(source.name);
        source.name = entry.name;
        statusWrites.push({ kind: "status.rename", from, to: entry.name });
        lastPosition = Number(source.position);
        return;
      }
      const positions = working.map((row) => Number(row.position));
      let position: number;
      if (index === 0) {
        position = positions.length === 0 ? 0 : Math.min(...positions) - 1;
      } else {
        const prev = lastPosition!;
        const greater = positions.filter((candidate) => candidate > prev);
        position = greater.length === 0 ? prev + 1 : (prev + Math.min(...greater)) / 2;
      }
      const row = { id: `st-${++this.seq}`, name: entry.name, category: entry.category, position };
      working.push(row);
      used.add(String(row.id));
      statusWrites.push({
        kind: "status.create",
        name: entry.name,
        category: entry.category,
        position,
      });
      lastPosition = position;
    });

    let parsedRules:
      | {
          rule: Json;
          identity: string;
        }[]
      | undefined;
    if (document.rules !== undefined) {
      if (!Array.isArray(document.rules)) throw invalid("rules must be an array", "rules");
      const links = this.teamRepoLinks.get(teamKey) ?? [];
      const seen = new Set<string>();
      parsedRules = document.rules.map((entry: unknown, index: number) => {
        const field = `rules[${index}]`;
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          throw invalid("Each rule must be an object", field);
        }
        const row = entry as Json;
        if (
          typeof row.on !== "string" ||
          !RULE_TRIGGERS.includes(row.on as (typeof RULE_TRIGGERS)[number])
        ) {
          throw invalid("Unknown trigger", `${field}.on`);
        }
        if (!("moveTo" in row)) {
          throw invalid("moveTo is required (use null for no action)", `${field}.moveTo`);
        }
        let moveTo: string | null;
        if (row.moveTo === null) {
          moveTo = null;
        } else if (typeof row.moveTo === "string") {
          const match = working.find(
            (status) => String(status.name).toLowerCase() === row.moveTo.trim().toLowerCase(),
          );
          if (match === undefined) {
            throw invalid(`Unknown status "${row.moveTo}"`, `${field}.moveTo`);
          }
          moveTo = String(match.name);
        } else {
          throw invalid("moveTo must be a status name or null", `${field}.moveTo`);
        }
        if (row.allowBackward !== undefined && typeof row.allowBackward !== "boolean") {
          throw invalid("allowBackward must be true or false", `${field}.allowBackward`);
        }
        if (row.enabled !== undefined && typeof row.enabled !== "boolean") {
          throw invalid("enabled must be true or false", `${field}.enabled`);
        }
        let repo: string | undefined;
        if (row.repo !== undefined && row.repo !== null) {
          if (typeof row.repo !== "string") throw invalid("repo must be a string", `${field}.repo`);
          const link = links.find(
            (candidate) => candidate.repoFullName.toLowerCase() === row.repo.trim().toLowerCase(),
          );
          if (link === undefined) {
            throw invalid("The repository is not linked to this team", `${field}.repo`);
          }
          repo = link.repoFullName;
        }
        let branch: string | undefined;
        if (row.branch !== undefined && row.branch !== null) {
          if (typeof row.branch !== "string") {
            throw invalid("branch must be a string", `${field}.branch`);
          }
          const problem = validateBranchGlob(row.branch);
          if (problem !== null) throw invalid(problem, `${field}.branch`);
          branch = row.branch;
        }
        const allowBackward = row.allowBackward === true;
        const enabled = row.enabled !== false;
        const display: Json = {
          on: row.on,
          moveTo,
          ...(repo === undefined ? {} : { repo }),
          ...(branch === undefined ? {} : { branch }),
          ...(allowBackward ? { allowBackward: true } : {}),
          ...(enabled ? {} : { enabled: false }),
        };
        const identity = this.ruleIdentity({
          ...display,
          allowBackward,
          enabled,
        });
        if (seen.has(identity)) throw invalid("Duplicate rule", field);
        seen.add(identity);
        return { rule: display, identity };
      });
    }

    const changes: Json[] = [...statusWrites];
    const existingRules = (this.teamRules.get(teamKey) ?? [])
      .map((row) => ({ ...row }))
      .sort(
        (a, b) =>
          Number(a.position) - Number(b.position) || String(a.id).localeCompare(String(b.id)),
      );
    const matched = new Set<string>();
    const creates: Json[] = [];
    const reorders: { row: Json; position: number }[] = [];
    const archives: Json[] = [];
    if (parsedRules !== undefined) {
      parsedRules.forEach((entry, index) => {
        const position = (index + 1) * 10;
        const found = existingRules.find(
          (row) => !matched.has(String(row.id)) && this.ruleIdentity(row) === entry.identity,
        );
        if (found === undefined) {
          creates.push({ rule: entry.rule, position });
          changes.push({ kind: "rule.create", rule: entry.rule, position });
        } else {
          matched.add(String(found.id));
          if (Number(found.position) !== position) {
            reorders.push({ row: found, position });
            changes.push({
              kind: "rule.reorder",
              rule: entry.rule,
              from: Number(found.position),
              to: position,
            });
          }
        }
      });
      for (const row of existingRules) {
        if (matched.has(String(row.id))) continue;
        archives.push(row);
        changes.push({
          kind: "rule.archive",
          rule: this.ruleView(row),
          position: Number(row.position),
        });
      }
    }

    if (!dryRun) {
      this.teamStatuses.set(teamKey, working);
      if (parsedRules !== undefined) {
        const archivedIds = new Set(archives.map((row) => String(row.id)));
        const next = existingRules.filter((row) => !archivedIds.has(String(row.id)));
        for (const reorder of reorders) {
          const row = next.find((candidate) => String(candidate.id) === String(reorder.row.id));
          if (row !== undefined) row.position = reorder.position;
        }
        for (const create of creates) {
          next.push({
            id: `rule-${++this.seq}`,
            ...create.rule,
            position: create.position,
          });
        }
        next.sort(
          (a, b) =>
            Number(a.position) - Number(b.position) || String(a.id).localeCompare(String(b.id)),
        );
        this.teamRules.set(teamKey, next);
      }
    }
    return { changes };
  }

  private handle(route: string, body: Json): unknown {
    switch (route) {
      case "agent.whoami": {
        const whoami: Json = {
          agent: this.agent,
          delegator: { id: "member-ana", displayName: "Ana" },
          workspace: { id: "ws-1", name: "Acme", slug: "acme", issuePrefix: "RMK" },
          scopes: this.scopes,
          personalScope: false,
          teams: [
            { id: "team-core", key: "CORE", name: "Core" },
            { id: "team-web", key: "WEB", name: "Web" },
          ],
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
      case "issues.list": {
        this.teamCheck(body.teamKey);
        const all = [...this.issues.values()].map((row) => row.issue);
        const statuses = [...this.teamStatuses.values()].flat();
        const statusOf = (id: string) => statuses.find((s) => s.id === id)?.category;
        const filtered = all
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
        const replay = this.replays.get(`issue:${body.operationId}`);
        if (replay !== undefined) return replay;
        if (!this.scopes.includes("publish")) {
          const changesetId = `cs-${++this.seq}`;
          this.changesets.add(changesetId);
          const draft = { draft: true, changesetId };
          this.replays.set(`issue:${body.operationId}`, draft);
          return draft;
        }
        const key = this.addIssue({ title: body.title, statusId: body.statusId });
        const row = this.row(key);
        if (typeof body.issueId === "string") row.issue.id = body.issueId;
        row.issue.priority = body.priority ?? 0;
        row.issue.labelIds = body.labelIds ?? [];
        for (const name of ["projectId", "estimate", "startDate", "dueDate", "parentIssueId"]) {
          if (body[name] !== undefined) row.issue[name] = body[name];
        }
        if (body.specDocKey !== undefined) row.issue.specDocId = `doc-${body.specDocKey.slice(4)}`;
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
            row.issue.specDocId = value === null ? undefined : `doc-${String(value).slice(4)}`;
            logged.specDocId = row.issue.specDocId ?? null;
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
        if (
          row.holder !== null &&
          row.holder.expiresAt > this.now &&
          row.leaseToken !== body.leaseToken
        ) {
          throw this.error(409, "CONFLICT", "Another agent holds the lease.", { reason: "leased" });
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
        return {
          issue: row.issue,
          branchName: this.branch(row),
          lease: { id: `lease-${row.issue.id}`, issueId: row.issue.id, rev: 1, holder: row.holder },
        };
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
        const statuses = (this.teamStatuses.get(String(body.teamKey)) ?? []).map((row) => ({
          name: row.name,
          category: row.category,
        }));
        return {
          statuses,
          rules: (this.teamRules.get(String(body.teamKey)) ?? []).map((rule) =>
            this.ruleView(rule),
          ),
          unlinkedRepoRules: this.unlinkedRepoRules.get(String(body.teamKey)) ?? [],
        };
      }
      case "workflow.apply": {
        this.teamCheck(body.teamKey);
        return this.applyWorkflow(String(body.teamKey), body.document, body.dryRun === true);
      }
      case "docs.list": {
        const all = [...this.docs.values()].map((row) => row.doc);
        const docs =
          body.teamKey === undefined
            ? all
            : (this.teamCheck(body.teamKey), all.filter((d) => d.scopeKey === "team:team-core"));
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
          scopeKey: publishes && body.teamKey !== undefined ? "team:team-core" : "user:member-ana",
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
        row.doc.scopeKey = "team:team-core";
        row.doc.teamKey = "CORE";
        row.doc.rev += 1;
        return { rev: row.doc.rev, otEpoch: 0 };
      }
      default:
        throw this.error(404, "NOT_FOUND", `The fake server has no ${route}.`);
    }
  }
}
