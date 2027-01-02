import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv, type Env } from "./harness";

const snapshotPath = (env: Env, key = "CORE-11") =>
  join(env.cwd, ".rumik", "sessions", "ws-1", `${key}.json`);
const readSnap = (env: Env, key = "CORE-11") =>
  JSON.parse(readFileSync(snapshotPath(env, key), "utf8"));

describe("issues list", () => {
  it("prints a table with names, not ids", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team", "core"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("CORE-11");
    expect(r.out).toContain("Todo");
    expect(r.out).toContain("Fix login");
    expect(env.server.callsTo("issues.list")[0]!.body.teamKey).toBe("CORE");
  });

  it("filters by status category and text", async () => {
    const env = makeEnv();
    env.server.addIssue({ title: "Started thing", statusId: "st-progress" });
    const r = await env.rumik([
      "issues",
      "list",
      "--team",
      "CORE",
      "--status-category",
      "started",
      "--json",
    ]);
    expect(r.json.issues.map((i: { key: string }) => i.key)).toEqual(["CORE-12"]);
    const text = await env.rumik(["issues", "list", "--team", "CORE", "--text", "login", "--json"]);
    expect(text.json.issues.map((i: { key: string }) => i.key)).toEqual(["CORE-11"]);
  });

  it("rejects a bad status category with the valid ones", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team", "CORE", "--status-category", "wip"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("unstarted");
    expect(env.server.calls).toHaveLength(0);
  });

  it("filters by an exact status name and refuses it with a category", async () => {
    const env = makeEnv();
    env.server.addIssue({ title: "Triage me", statusId: "st-backlog" });
    const r = await env.rumik([
      "issues",
      "list",
      "--team",
      "CORE",
      "--status",
      "Backlog",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json.issues.map((issue: { title: string }) => issue.title)).toEqual(["Triage me"]);
    expect(env.server.callsTo("issues.list")[0]!.body.statusId).toBe("st-backlog");
    const both = await env.rumik([
      "issues",
      "list",
      "--team",
      "CORE",
      "--status",
      "Backlog",
      "--status-category",
      "backlog",
    ]);
    expect(both.code).toBe(2);
    expect(both.err).toContain("not both");
    const callsBefore = env.server.callsTo("issues.list").length;
    const unknown = await env.rumik(["issues", "list", "--team", "CORE", "--status", "Doing"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("Backlog");
    expect(env.server.callsTo("issues.list")).toHaveLength(callsBefore);
  });

  it("pages with --limit and follows every page with --all", async () => {
    const env = makeEnv();
    env.server.addIssue({ title: "B" });
    env.server.addIssue({ title: "C" });
    const page = await env.rumik(["issues", "list", "--team", "CORE", "--limit", "2", "--json"]);
    expect(page.json.issues).toHaveLength(2);
    expect(page.json.nextCursor).toBe("2");
    const human = await env.rumik(["issues", "list", "--team", "CORE", "--limit", "2"]);
    expect(human.out).toContain("--cursor 2");
    const all = await env.rumik([
      "issues",
      "list",
      "--team",
      "CORE",
      "--limit",
      "2",
      "--all",
      "--json",
    ]);
    expect(all.json.issues).toHaveLength(3);
    expect(all.json.nextCursor).toBeNull();
    const both = await env.rumik(["issues", "list", "--team", "CORE", "--all", "--cursor", "1"]);
    expect(both.code).toBe(2);
  });

  it("says so when nothing matches, keeping the cursor when more pages follow", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team", "CORE", "--text", "zzz"]);
    expect(r.out).toContain("No issues match.");
    const fetch = env.server.fetch;
    (env.server as unknown as { fetch: typeof fetch }).fetch = async (url, init) => {
      if (url.endsWith("/agent/v1/issues.list")) {
        const body = JSON.parse(String(init.body)) as { text?: string };
        if (body.text === "empty-page") {
          return new Response(JSON.stringify({ data: { issues: [], nextCursor: "c2" } }), {
            status: 200,
          });
        }
      }
      return fetch(url, init);
    };
    const next = await env.rumik(["issues", "list", "--team", "CORE", "--text", "empty-page"]);
    expect(next.out).toContain("No issues match on this page.");
    expect(next.out).toContain("More: rerun with --cursor c2");
  });

  it("describes the ordering and text filter accurately", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--help"]);
    expect(r.out).toContain("sort-key order");
    expect(r.out).not.toContain("newest numbers first");
    expect(r.out).toContain("Match title text or exact issue key.");
  });

  it("treats --team --json as a missing value with the valid teams", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error).toMatchObject({ field: "team" });
    expect(r.json.error.options).toEqual(["CORE", "WEB"]);
  });
});

describe("issues get", () => {
  it("shows metadata then the description as Markdown, with comments on request", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "Seen in prod too.");
    const r = await env.rumik(["issues", "get", "CORE-11", "--comments"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("CORE-11  Fix login");
    expect(r.out).toContain("status: Todo");
    expect(r.out).toContain("Users cannot log in.");
    expect(r.out).toContain("Seen in prod too.");
    expect(r.out).not.toContain('"type":"doc"');
  });

  it("says No comments when every comment was deleted", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "Gone.");
    env.server.issues.get("CORE-11")!.comments[0]!.deletedAt = env.server.now;
    const r = await env.rumik(["issues", "get", "CORE-11", "--comments"]);
    expect(r.out).toContain("No comments.");
    expect(r.out).not.toContain("Gone.");
  });

  it("--md prints only the Markdown", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "get", "CORE-11", "--md"]);
    expect(r.out.trim()).toBe("Users cannot log in.");
  });

  it("--json has the Markdown and the revisions, never ProseMirror", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "get", "core-11", "--json"]);
    expect(r.json.description).toEqual({ markdown: "Users cannot log in.\n", bodyRev: 1 });
    expect(r.json.issue.key).toBe("CORE-11");
    expect(r.out).not.toContain('"content"');
    expect(r.json.comments).toBeUndefined();
  });

  it("--md and --json together are a usage error", async () => {
    const env = makeEnv();
    expect((await env.rumik(["issues", "get", "CORE-11", "--md", "--json"])).code).toBe(2);
  });

  it("--track saves a snapshot", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "get", "CORE-11", "--track"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("Tracking CORE-11");
    expect(readSnap(env).startRev).toBe(1);
  });

  it("an unknown issue is exit 1 with the NOT_FOUND hint; a bad key is exit 2", async () => {
    const env = makeEnv();
    const missing = await env.rumik(["issues", "get", "CORE-999"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("error [NOT_FOUND]");
    expect(missing.err).toContain("hint:");
    const bad = await env.rumik(["issues", "get", "not-a-key"]);
    expect(bad.code).toBe(2);
    expect(env.server.callsTo("issues.get")).toHaveLength(1);
  });
});

describe("issues create", () => {
  it("creates with names resolved to ids and a Markdown body", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "plan.md"), "## Plan\n\n- [ ] one\n- [ ] two\n");
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "  Add SSO ",
      "--status",
      "in progress",
      "--priority",
      "high",
      "--labels",
      "bug,API",
      "--project",
      "importer",
      "--body-file",
      "plan.md",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ draft: false, key: "CORE-12" });
    const sent = env.server.callsTo("issues.create")[0]!.body;
    expect(sent).toMatchObject({
      teamKey: "CORE",
      title: "Add SSO",
      statusId: "st-progress",
      priority: 2,
      labelIds: ["lb-bug", "lb-api"],
      projectId: "pr-importer",
    });
    expect(typeof sent.operationId).toBe("string");
    const got = await env.rumik(["issues", "get", "CORE-12", "--md"]);
    expect(got.out).toContain("## Plan");
    expect(got.out).toContain("- [ ] one");
  });

  it("--spec links a document", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--spec",
      "DOC-3",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.create")[0]!.body.specDocKey).toBe("DOC-3");
  });

  it("--spec and --docs create an issue with three documents, shown by key", async () => {
    const env = makeEnv();
    env.server.addDoc({ title: "API notes" });
    env.server.addDoc({ title: "Research" });
    const create = ["issues", "create", "--team", "CORE", "--title", "T"];
    const r = await env.rumik([...create, "--spec", "DOC-3", "--docs", "DOC-4,DOC-5"]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.create")[0]!.body).toMatchObject({
      specDocKey: "DOC-3",
      docKeys: ["DOC-4", "DOC-5"],
    });
    const got = await env.rumik(["issues", "get", "CORE-12"]);
    expect(got.out).toContain("\nspec doc: DOC-3\nlinked docs: DOC-4, DOC-5\n");
    const json = await env.rumik(["issues", "get", "CORE-12", "--json"]);
    expect(json.json.issue.docIds).toEqual(["doc-4", "doc-5"]);
    expect(json.json.docs).toEqual([
      { id: "doc-3", key: "DOC-3" },
      { id: "doc-4", key: "DOC-4" },
      { id: "doc-5", key: "DOC-5" },
    ]);
  });

  it("takes the body from stdin with --body-file -", async () => {
    const env = makeEnv({ stdin: "From stdin.\n" });
    await env.rumik(["issues", "create", "--team", "CORE", "--title", "T", "--body-file", "-"]);
    const got = await env.rumik(["issues", "get", "CORE-12", "--md"]);
    expect(got.out.trim()).toBe("From stdin.");
  });

  it("posts the comments of --comments-file in order", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "c.json"), JSON.stringify(["first", { body: "second" }]));
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--comments-file",
      "c.json",
      "--json",
    ]);
    expect(r.json.comments).toHaveLength(2);
    expect(env.server.callsTo("comments.create").map((c) => c.body.body)).toEqual([
      "first",
      "second",
    ]);
  });

  it("makes a private draft without the publish scope and says how to publish it", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    writeFileSync(join(env.cwd, "c.json"), JSON.stringify(["x"]));
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--comments-file",
      "c.json",
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("private draft");
    expect(r.out).toMatch(/rumik drafts publish cs-\d+/);
    expect(r.err).toContain("not posted");
    expect(server.callsTo("comments.create")).toHaveLength(0);
  });

  it("requires a title and a valid team", async () => {
    const env = makeEnv();
    const noTitle = await env.rumik(["issues", "create", "--team", "CORE"]);
    expect(noTitle.code).toBe(2);
    expect(noTitle.err).toContain("--title");
    const badTeam = await env.rumik(["issues", "create", "--team", "NOPE", "--title", "T"]);
    expect(badTeam.code).toBe(2);
    expect(badTeam.err).toContain("CORE");
    expect(env.server.callsTo("issues.create")).toHaveLength(0);
  });

  it("refuses Markdown the editor cannot hold, before sending anything", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--body",
      "<div>raw html</div>",
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/line 1/i);
    expect(env.server.callsTo("issues.create")).toHaveLength(0);
  });

  it("--body and --body-file together are a usage error", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "a.md"), "x");
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--body",
      "y",
      "--body-file",
      "a.md",
    ]);
    expect(r.code).toBe(2);
  });

  it("accepts a dash-leading --body value", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--body",
      "- [ ] task",
    ]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.create")).toHaveLength(1);
  });
});

describe("issues start and snapshots", () => {
  it("claims the lease and writes a 0600 snapshot with the baseline", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "start",
      "CORE-11",
      "--ttl",
      "20",
      "--run-url",
      "https://ci.example/run/1",
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Started CORE-11 (In Progress)");
    expect(r.out).toContain("rumik issues diff CORE-11");
    const file = snapshotPath(env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const snap = readSnap(env);
    expect(snap).toMatchObject({
      version: 1,
      key: "CORE-11",
      agentId: "agent-1",
      startedAt: env.server.now,
      startRev: 2,
      startBodyRev: 1,
      startDescriptionMd: "Users cannot log in.\n",
      lastCommentId: null,
      branchName: "core-11-fix-login",
    });
    expect(snap.startFields.statusId).toBe("st-progress");
    expect(snap.leaseToken).toMatch(/^[\w-]{16,}$/);
    expect(snap.lease.runUrl).toBe("https://ci.example/run/1");
    const sent = env.server.callsTo("issues.start")[0]!.body;
    expect(sent).toMatchObject({
      key: "CORE-11",
      ttlMinutes: 20,
      runUrl: "https://ci.example/run/1",
    });
    expect(sent.leaseToken).toBe(snap.leaseToken);
  });

  it("records the newest comment id", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "one");
    const id = env.server.humanComment("CORE-11", "two");
    await env.rumik(["issues", "start", "CORE-11"]);
    expect(readSnap(env).lastCommentId).toBe(id);
  });

  it("finds the snapshot from a subdirectory of the project", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const nested = join(env.cwd, "src");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(nested);
    const r = await env.rumik(["issues", "diff", "CORE-11"], { cwd: nested });
    expect(r.code).toBe(0);
    expect(r.out).toContain("no changes");
  });

  it("is refused while another agent holds the lease", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const other = makeEnv({ server: env.server });
    const r = await other.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(4);
    expect(r.err).toContain("error [CONFLICT]");
  });

  it("without the lease scope exits 3 and writes no snapshot", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write", "publish"];
    const env = makeEnv({ server });
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("scope");
    expect(() => statSync(snapshotPath(env))).toThrow();
  });

  it("prints the issue's content, so no second command is needed to read it", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "Seen in prod too.");
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(r.out.indexOf("CORE-11  Fix login")).toBeGreaterThan(r.out.indexOf("Snapshot: "));
    expect(r.out.indexOf("Users cannot log in.")).toBeGreaterThan(r.out.indexOf("CORE-11  Fix"));
    expect(r.out).toMatch(/\nComments\n- member member-bob, .+\n {2}Seen in prod too\./);
    expect(r.out.match(/core-11-fix-login/g)).toHaveLength(1);
  });

  it("prints the spec document like issues get, which keeps it under the branch", async () => {
    const env = makeEnv();
    env.server.issues.get("CORE-11")!.issue.specDocId = "doc-spec";
    const got = await env.rumik(["issues", "get", "CORE-11"]);
    expect(got.out).toMatch(/\nbranch: core-11-fix-login\nspec doc id: doc-spec\n/);
    const started = await env.rumik(["issues", "start", "CORE-11"]);
    expect(started.out).toContain("\nspec doc id: doc-spec\n");
  });

  it("--json carries the description and comments in the shape of issues get", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "Seen in prod too.");
    const started = await env.rumik(["issues", "start", "CORE-11", "--json"]);
    const got = await env.rumik(["issues", "get", "CORE-11", "--comments", "--json"]);
    expect(started.json.description).toEqual({ markdown: "Users cannot log in.\n", bodyRev: 1 });
    expect(started.json.description).toEqual(got.json.description);
    expect(started.json.comments).toHaveLength(1);
    expect(started.json.comments).toEqual(got.json.comments);
  });

  it("without the read scope starts the issue and says the content was not read", async () => {
    const server = new FakeServer();
    server.scopes = ["publish", "lease"];
    server.humanComment("CORE-11", "Seen in prod too.");
    const env = makeEnv({ server });
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Started CORE-11");
    expect(r.out).toContain("Lease until ");
    expect(r.out).toContain("CORE-11  Fix login");
    expect(r.out).toContain("(description and comments not read: the key has no read scope)");
    expect(r.out).not.toContain("(no description)");
    expect(r.out).not.toContain("No comments.");
    expect(r.out).not.toContain("body rev");
    await env.rumik(["leases", "release", "CORE-11"]);
    const json = await env.rumik(["issues", "start", "CORE-11", "--json"]);
    expect(json.json.lease.expiresAt).toBeGreaterThan(0);
    expect(json.json).not.toHaveProperty("description");
    expect(json.json).not.toHaveProperty("comments");
  });

  it("sends one request each to claim, identify, read the issue and read its comments", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    expect(env.server.calledRoutes()).toEqual([
      "agent.whoami",
      "issues.start",
      "issues.get",
      "comments.list",
    ]);
  });
});

describe("issues next", () => {
  const conflictResponse = (reason: string) =>
    new Response(
      JSON.stringify({ error: { code: "CONFLICT", message: "Conflict.", data: { reason } } }),
      { status: 409 },
    );

  it("orders by priority, then list order, and prints the workspace and team", async () => {
    const env = makeEnv();
    env.server.addIssue({ title: "No priority", priority: 0 });
    env.server.addIssue({ title: "Medium", priority: 3 });
    const urgentFirst = env.server.addIssue({ title: "Urgent first", priority: 1 });
    env.server.addIssue({ title: "Urgent second", priority: 1 });
    const r = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.issue.key).toBe(urgentFirst);
    expect(r.json.workspace).toMatchObject({ name: "Acme", slug: "acme" });
    expect(r.json.team).toMatchObject({ key: "CORE", name: "Core" });
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
    const human = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("workspace: Acme (acme)");
    expect(human.out).toContain("team: CORE (Core)");
    expect(human.out).toContain(`CORE-${Number(urgentFirst.split("-")[1])}  Urgent first`);
  });

  it("without --start skips issues that hold a lease", async () => {
    const env = makeEnv();
    const held = env.server.addIssue({ title: "Held", priority: 1 });
    const free = env.server.addIssue({ title: "Free", priority: 2 });
    env.server.holdLease(held);
    const r = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.issue.key).toBe(free);
    expect(r.json.lease).toBeNull();
    expect(env.server.callsTo("issues.get").map((call) => call.body.key)).toEqual([held, free]);
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
  });

  it.each([{ statusId: "st-moved" }, { statusId: "st-todo", archivedAt: 1 }])(
    "without --start skips an issue that left the queue after the list: %o",
    async (left) => {
      const env = makeEnv();
      env.server.addIssue({ title: "Gone", priority: 1 });
      const free = env.server.addIssue({ title: "Free", priority: 2 });
      env.server.failOnce.set(
        "issues.get",
        new Response(JSON.stringify({ data: { issue: left, lease: null, description: null } }), {
          status: 200,
        }),
      );
      const r = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo", "--json"]);
      expect(r.code).toBe(0);
      expect(r.json.issue.key).toBe(free);
    },
  );

  it("two concurrent calls with --start never take the same issue", async () => {
    const env = makeEnv();
    const firstKey = env.server.addIssue({ title: "First up", priority: 1 });
    const secondKey = env.server.addIssue({ title: "Second up", priority: 2 });
    const args = ["issues", "next", "--team", "CORE", "--status", "Todo", "--start", "--json"];
    const results = await Promise.all([env.rumik(args), env.rumik(args)]);
    expect(results.map((r) => r.code)).toEqual([0, 0]);
    expect(results.map((r) => r.json.issue.key).sort()).toEqual([firstKey, secondKey].sort());
    const claims = env.server.callsTo("issues.start").filter((c) => c.body.key === firstKey);
    expect(claims).toHaveLength(2);
  });

  it("with --start claims the issue, saves its snapshot, and the next call gets another", async () => {
    const env = makeEnv();
    const firstKey = env.server.addIssue({ title: "First up", priority: 1 });
    const secondKey = env.server.addIssue({ title: "Second up", priority: 2 });
    const r1 = await env.rumik([
      "issues",
      "next",
      "--team",
      "CORE",
      "--status",
      "Todo",
      "--start",
      "--ttl",
      "20",
      "--run-url",
      "https://ci.example/run/1",
      "--json",
    ]);
    expect(r1.code).toBe(0);
    expect(r1.json).toMatchObject({
      key: firstKey,
      issue: { key: firstKey },
      workspace: { slug: "acme" },
      team: { key: "CORE" },
    });
    const sent = env.server.callsTo("issues.start")[0]!.body;
    expect(sent).toMatchObject({
      key: firstKey,
      ifStatusId: "st-todo",
      ttlMinutes: 20,
      runUrl: "https://ci.example/run/1",
    });
    const snap = readSnap(env, firstKey);
    expect(snap.key).toBe(firstKey);
    expect(snap.leaseToken).toBe(sent.leaseToken);
    expect(snap.lease.runUrl).toBe("https://ci.example/run/1");

    const r2 = await env.rumik([
      "issues",
      "next",
      "--team",
      "CORE",
      "--status",
      "Todo",
      "--start",
      "--json",
    ]);
    expect(r2.code).toBe(0);
    expect(r2.json.issue.key).toBe(secondKey);
    expect(r2.json.issue.key).not.toBe(firstKey);
    expect(statSync(snapshotPath(env, secondKey)).isFile()).toBe(true);
  });

  it("with --start prints the description and the comments with no extra request", async () => {
    const env = makeEnv();
    const key = env.server.addIssue({ title: "First up", priority: 1, description: "Do **it**." });
    env.server.humanComment(key, "Mind the edge case.");
    const args = ["issues", "next", "--team", "CORE", "--status", "Todo", "--start"];
    const r = await env.rumik(args);
    expect(r.code).toBe(0);
    expect(r.out.indexOf(`${key}  First up`)).toBeGreaterThan(r.out.indexOf("Snapshot: "));
    expect(r.out).toContain("Do **it**.");
    expect(r.out).toContain("  Mind the edge case.");
    expect(env.server.calledRoutes()).toEqual([
      "agent.whoami",
      "issues.list",
      "issues.start",
      "issues.get",
      "comments.list",
    ]);
  });

  it("with --start --json carries the description and comments, null and [] when empty", async () => {
    const env = makeEnv();
    const full = env.server.addIssue({ title: "Full", priority: 1, description: "Do it." });
    env.server.humanComment(full, "Mind the edge case.");
    env.server.addIssue({ title: "Bare", priority: 2 });
    const args = ["issues", "next", "--team", "CORE", "--status", "Todo", "--start"];
    const first = await env.rumik([...args, "--json"]);
    expect(first.json.description).toEqual({ markdown: "Do it.\n", bodyRev: 1 });
    expect(first.json.comments.map((c: { body: string }) => c.body)).toEqual([
      "Mind the edge case.",
    ]);
    const second = await env.rumik([...args, "--json"]);
    expect(second.json.issue.title).toBe("Bare");
    expect(second.json.description).toBeNull();
    expect(second.json.comments).toEqual([]);
  });

  it("with --start says so when the issue has no description and no comments", async () => {
    const env = makeEnv();
    env.server.addIssue({ title: "Bare", priority: 1 });
    const args = ["issues", "next", "--team", "CORE", "--status", "Todo", "--start"];
    const r = await env.rumik(args);
    expect(r.out).toContain("(no description)");
    expect(r.out).toContain("No comments.");
  });

  it("with --start never says the issue is empty when the read is refused", async () => {
    const env = makeEnv();
    env.server.failOnce.set(
      "issues.get",
      new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "No.", data: {} } }), {
        status: 403,
      }),
    );
    const args = ["issues", "next", "--team", "CORE", "--status", "Todo", "--start"];
    const r = await env.rumik(args);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Lease until ");
    expect(r.out).toContain("(description and comments not read");
    expect(r.out).not.toContain("(no description)");
  });

  it.each(["leased", "status", "archived"])(
    "with --start moves on after a CONFLICT %s",
    async (reason) => {
      const env = makeEnv();
      const skipped = env.server.addIssue({ title: "Skip me", priority: 1 });
      const nextKey = env.server.addIssue({ title: "Take me", priority: 2 });
      env.server.failOnce.set("issues.start", conflictResponse(reason));
      const r = await env.rumik([
        "issues",
        "next",
        "--team",
        "CORE",
        "--status",
        "Todo",
        "--start",
        "--json",
      ]);
      expect(r.code).toBe(0);
      expect(r.json.issue.key).toBe(nextKey);
      expect(env.server.callsTo("issues.start").map((call) => call.body.key)).toEqual([
        skipped,
        nextKey,
      ]);
      expect(() => statSync(snapshotPath(env, skipped))).toThrow();
    },
  );

  it("with --start stops on any other error", async () => {
    const env = makeEnv();
    const failed = env.server.addIssue({ title: "Fails", priority: 1 });
    env.server.addIssue({ title: "Would be next", priority: 2 });
    env.server.failOnce.set(
      "issues.start",
      new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Gone.", data: {} } }), {
        status: 404,
      }),
    );
    const r = await env.rumik([
      "issues",
      "next",
      "--team",
      "CORE",
      "--status",
      "Todo",
      "--start",
      "--json",
    ]);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe("NOT_FOUND");
    expect(env.server.callsTo("issues.start").map((call) => call.body.key)).toEqual([failed]);
    expect(() => statSync(snapshotPath(env, failed))).toThrow();
  });

  it("says No issues ready on an empty queue, with and without --start", async () => {
    const env = makeEnv();
    const json = await env.rumik([
      "issues",
      "next",
      "--team",
      "CORE",
      "--status",
      "Backlog",
      "--json",
    ]);
    expect(json.code).toBe(0);
    expect(json.json.issue).toBeNull();
    expect(json.json.workspace).toMatchObject({ slug: "acme" });
    const text = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Backlog"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("No issues ready.");
    const started = await env.rumik([
      "issues",
      "next",
      "--team",
      "CORE",
      "--status",
      "Backlog",
      "--start",
      "--json",
    ]);
    expect(started.code).toBe(0);
    expect(started.json.issue).toBeNull();
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
  });

  it("says No issues ready when every issue in the queue is leased", async () => {
    const env = makeEnv();
    env.server.holdLease("CORE-11");
    const r = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.issue).toBeNull();
  });

  it("with --start refuses a queue status outside backlog and unstarted", async () => {
    for (const status of ["In Progress", "In Review", "Done"]) {
      const env = makeEnv();
      const r = await env.rumik([
        "issues",
        "next",
        "--team",
        "CORE",
        "--status",
        status,
        "--start",
      ]);
      expect(r.code, status).toBe(2);
      expect(r.err).toContain("--start");
      expect(env.server.callsTo("issues.list")).toHaveLength(0);
      expect(env.server.callsTo("issues.start")).toHaveLength(0);
    }
  });

  it("answers NOT_FOUND and writes nothing for a team the key does not cover", async () => {
    const server = new FakeServer();
    server.coveredTeams = ["WEB"];
    const env = makeEnv({ server });
    const r = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Todo", "--start"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("NOT_FOUND");
    expect(server.callsTo("issues.start")).toHaveLength(0);
    expect(() => statSync(snapshotPath(env))).toThrow();
  });

  it("missing or unknown --status lists the team's statuses", async () => {
    const env = makeEnv();
    const unknown = await env.rumik(["issues", "next", "--team", "CORE", "--status", "Doing"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("In Progress");
  });
});

describe("issues diff", () => {
  it("shows nothing when nothing changed", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const r = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.changed).toBe(false);
  });

  it("reports changed fields with the actor, a line diff of the description and new comments", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit(
      "CORE-11",
      { title: "Fix login redirect", priority: 3 },
      "Users cannot log in.\n\nRepro: open /login twice.",
    );
    env.server.humanComment("CORE-11", "Please also cover SSO.");
    const r = await env.rumik(["issues", "diff", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "title: Fix login -> Fix login redirect  by Bob (member) at 2026-12-17T10:01:00Z",
    );
    expect(r.out).toContain("priority: none -> medium");
    expect(r.out).toMatch(/^\+ ?Repro: open \/login twice\.$/m);
    expect(r.out).toContain("Please also cover SSO.");
    const json = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(json.json.changed).toBe(true);
    expect(json.json.rev).toEqual({ from: 2, to: 3 });
    expect(json.json.bodyRev).toEqual({ from: 1, to: 2 });
    expect(json.json.fields.map((f: { field: string }) => f.field).sort()).toEqual([
      "priority",
      "title",
    ]);
    expect(json.json.comments.added).toHaveLength(1);
    expect(json.json.description.changed).toBe(true);
    expect(env.server.callsTo("issues.activity")[0]!.body.sinceRev).toBe(2);
  });

  it("does not show the agent's own comments or writes back as someone else's changes", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    await env.rumik(["comments", "add", "CORE-11", "--body", "Working on it."]);
    await env.rumik(["issues", "update", "CORE-11", "--title", "Fix login now"]);
    const r = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(r.json.changed).toBe(false);
  });

  it("--accept moves the baseline", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 1 });
    const first = await env.rumik(["issues", "diff", "CORE-11", "--accept", "--json"]);
    expect(first.json.changed).toBe(true);
    const second = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(second.json.changed).toBe(false);
    // The start values stay as they were for the whole session.
    expect(readSnap(env).startRev).toBe(2);
  });

  it("without a snapshot says how to make one", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "diff", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("rumik issues start CORE-11");
  });
});

describe("issues update", () => {
  it("changes fields by name", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "update",
      "CORE-11",
      "--status",
      "In Review",
      "--priority",
      "2",
      "--labels",
      "bug",
      "--title",
      "New",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ key: "CORE-11", rev: 2 });
    expect(env.server.callsTo("issues.update")[0]!.body.patch).toEqual({
      title: "New",
      statusId: "st-review",
      priority: 2,
      labelIds: ["lb-bug"],
    });
  });

  it("writes a description against the current body revision when there is no snapshot", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--body", "Rewritten."]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("No snapshot");
    expect(r.out).toContain("body rev 2");
    expect((await env.rumik(["issues", "get", "CORE-11", "--md"])).out.trim()).toBe("Rewritten.");
  });

  it("links and clears the spec document", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "update", "CORE-11", "--spec", "DOC-3"]);
    expect(env.server.callsTo("issues.update")[0]!.body.patch).toEqual({ specDocKey: "DOC-3" });
    await env.rumik(["issues", "update", "CORE-11", "--clear-spec"]);
    expect(env.server.callsTo("issues.update")[1]!.body.patch).toEqual({ specDocKey: null });
    const both = await env.rumik([
      "issues",
      "update",
      "CORE-11",
      "--spec",
      "DOC-3",
      "--clear-spec",
    ]);
    expect(both.code).toBe(2);
  });

  it("replaces and clears the linked documents", async () => {
    const env = makeEnv();
    env.server.addDoc({ title: "API notes" });
    await env.rumik(["issues", "update", "CORE-11", "--docs", "DOC-3,DOC-4"]);
    await env.rumik(["issues", "update", "CORE-11", "--clear-docs"]);
    await env.rumik(["issues", "update", "CORE-11", "--docs", ""]);
    expect(env.server.callsTo("issues.update").map((call) => call.body.patch)).toEqual([
      { docKeys: ["DOC-3", "DOC-4"] },
      { docKeys: [] },
      { docKeys: [] },
    ]);
    expect(env.server.issues.get("CORE-11")!.issue.docIds).toBeUndefined();
    const both = await env.rumik([
      "issues",
      "update",
      "CORE-11",
      "--docs",
      "DOC-3",
      "--clear-docs",
    ]);
    expect(both.code).toBe(2);
    const unknown = await env.rumik(["issues", "update", "CORE-11", "--docs", "DOC-99"]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("Document not found");
  });

  it("compares linked documents sorted: a reorder is not a change, a new one is", async () => {
    const env = makeEnv();
    env.server.addDoc({ title: "API notes" });
    env.server.addDoc({ title: "Research" });
    await env.rumik(["issues", "update", "CORE-11", "--docs", "DOC-3,DOC-4"]);
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { docIds: ["doc-4", "doc-3"] });
    const reordered = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(reordered.json.fields).toEqual([]);
    env.server.humanEdit("CORE-11", { docIds: ["doc-4", "doc-3", "doc-5"] });
    const diff = await env.rumik(["issues", "diff", "CORE-11"]);
    expect(diff.out).toContain("linked docs: DOC-3, DOC-4 -> DOC-3, DOC-4, DOC-5");
  });

  it("names a document that is no longer linked in diff and history", async () => {
    const env = makeEnv();
    env.server.addDoc({ title: "API notes" });
    await env.rumik(["issues", "update", "CORE-11", "--docs", "DOC-3,DOC-4"]);
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { docIds: ["doc-4", "doc-99"] });
    const lists = () => env.server.callsTo("docs.list").length;

    const json = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(json.json.fields[0].before).toEqual(["doc-3", "doc-4"]);
    await env.rumik(["issues", "history", "CORE-11", "--json"]);
    expect(lists()).toBe(0);

    const diff = await env.rumik(["issues", "diff", "CORE-11"]);
    expect(diff.out).toContain("linked docs: DOC-3, DOC-4 -> DOC-4, doc-99");
    const history = await env.rumik(["issues", "history", "CORE-11"]);
    expect(history.out).toContain("linked docs: DOC-4, doc-99");
    expect(lists()).toBe(2);
  });

  it("reads a snapshot saved before linked documents were tracked as having none", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const saved = readSnap(env);
    delete saved.synced.fields.docIds;
    writeFileSync(snapshotPath(env), JSON.stringify(saved));
    const diff = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(diff.json).toMatchObject({ changed: false, fields: [] });
  });

  it("its own spec and docs writes do not show up in the next diff", async () => {
    const env = makeEnv();
    env.server.addDoc({ title: "API notes" });
    await env.rumik(["issues", "update", "CORE-11", "--docs", "DOC-3,DOC-4"]);
    await env.rumik(["issues", "start", "CORE-11"]);
    await env.rumik(["issues", "update", "CORE-11", "--spec", "DOC-3"]);
    const diff = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(diff.json.changed).toBe(false);
    expect(diff.json.fields).toEqual([]);
    expect(env.server.issues.get("CORE-11")!.issue.docIds).toEqual(["doc-4"]);
  });

  it("refuses to write over changes made since the snapshot, then --force writes", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 4 });
    const updates = () => env.server.callsTo("issues.update").length;
    const refused = await env.rumik(["issues", "update", "CORE-11", "--title", "Mine"]);
    expect(refused.code).toBe(4);
    expect(refused.err).toContain("error [CONFLICT]");
    expect(refused.err).toContain("rumik issues diff CORE-11");
    expect(updates()).toBe(0);
    const forced = await env.rumik(["issues", "update", "CORE-11", "--title", "Mine", "--force"]);
    expect(forced.code).toBe(0);
    expect(updates()).toBe(1);
  });

  it("a stale description baseRev from the server is a conflict with the current revision", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--body", "x", "--base-rev", "0"]);
    expect(r.code).toBe(4);
    expect(r.err).toContain("current revision 1");
  });

  it("after a write the snapshot follows it, so a second write is not refused", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const one = await env.rumik(["issues", "update", "CORE-11", "--body", "One."]);
    const two = await env.rumik(["issues", "update", "CORE-11", "--body", "Two."]);
    expect(one.code).toBe(0);
    expect(two.code).toBe(0);
  });

  it("needs something to change", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Nothing to update");
  });

  it("an unknown status lists the team's statuses", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--status", "Shipped"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Backlog");
    expect(r.err).toContain("In Review");
    expect(env.server.callsTo("issues.update")).toHaveLength(0);
  });

  it("keeps a successful write when refreshing the snapshot fails, with a warning", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.failOnce.set(
      "issues.get",
      new Response(
        JSON.stringify({ error: { code: "INTERNAL", message: "read down", data: {} } }),
        {
          status: 500,
        },
      ),
    );
    const human = await env.rumik(["issues", "update", "CORE-11", "--title", "Mine", "--force"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("Updated CORE-11 (rev 3)");
    expect(human.err).toContain("CORE-11");
    expect(human.err).toContain("rev 3");
    expect(human.err).toContain("read down");
    expect(human.err).toContain("rumik issues diff CORE-11 --accept");

    const jsonEnv = makeEnv();
    await jsonEnv.rumik(["issues", "start", "CORE-11"]);
    jsonEnv.server.failOnce.set(
      "issues.get",
      new Response(
        JSON.stringify({ error: { code: "INTERNAL", message: "read down", data: {} } }),
        {
          status: 500,
        },
      ),
    );
    const json = await jsonEnv.rumik([
      "issues",
      "update",
      "CORE-11",
      "--title",
      "Mine",
      "--force",
      "--json",
    ]);
    expect(json.code).toBe(0);
    expect(json.json).toMatchObject({ key: "CORE-11", rev: 3 });
    expect(json.err).toContain("rumik issues diff CORE-11 --accept");
  });
});

describe("issues history", () => {
  it("lists operations newest first with who did them", async () => {
    const env = makeEnv();
    env.server.humanEdit("CORE-11", { priority: 2 });
    env.server.humanEdit("CORE-11", { title: "Renamed" });
    const r = await env.rumik(["issues", "history", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(r.out.indexOf("r3")).toBeLessThan(r.out.indexOf("r2"));
    expect(r.out).toContain("Bob (member)");
    expect(r.out).toContain("title: Renamed");
  });

  it("--since-rev and --limit narrow it, --json returns the entries", async () => {
    const env = makeEnv();
    for (let i = 0; i < 4; i += 1) env.server.humanEdit("CORE-11", { priority: i });
    const since = await env.rumik(["issues", "history", "CORE-11", "--since-rev", "3", "--json"]);
    expect(since.json.activity.map((e: { rev: number }) => e.rev)).toEqual([5, 4]);
    const limited = await env.rumik(["issues", "history", "CORE-11", "--limit", "1", "--json"]);
    expect(limited.json.activity).toHaveLength(1);
    expect(limited.json.truncated).toBe(true);
    const sent = env.server.callsTo("issues.activity").map((c) => c.body);
    expect(sent[1]).toMatchObject({ key: "CORE-11", limit: 1 });
  });

  it("--since-snapshot starts from the snapshot's revision", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 1 });
    const r = await env.rumik(["issues", "history", "CORE-11", "--since-snapshot", "--json"]);
    expect(r.json.activity.map((e: { rev: number }) => e.rev)).toEqual([3]);
  });

  it("--since-snapshot keeps the baseline cursor across a forced write", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 4 });
    const forced = await env.rumik([
      "issues",
      "update",
      "CORE-11",
      "--title",
      "Mine",
      "--force",
      "--json",
    ]);
    expect(forced.code).toBe(0);
    const r = await env.rumik(["issues", "history", "CORE-11", "--since-snapshot", "--json"]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.activity").at(-1)!.body.sinceRev).toBe(2);
    expect(r.json.activity.map((e: { rev: number }) => e.rev)).toContain(3);
  });

  it("says so when there is no history", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "history", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(r.out.toLowerCase()).toContain("no ");
  });
});
