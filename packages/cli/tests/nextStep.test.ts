import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shellQuote } from "../src/nextStep";
import { parseCommand, problemsWith } from "./commandText";
import { fakeLinear } from "./fixtures/linear";
import { BASE, FakeServer, KEY, makeEnv, type Env } from "./harness";

function expectRunnable(next: string): void {
  const written = parseCommand(next);
  expect(written, next).not.toBeNull();
  expect(problemsWith(written!), next).toEqual([]);
}

async function errorOf(env: Env, argv: string[]) {
  const r = await env.rumik([...argv, "--json"]);
  expect(r.code, r.out).not.toBe(0);
  if (r.json.error.next !== undefined) expectRunnable(r.json.error.next);
  return r.json.error;
}

const argvOf = (next: string): string[] =>
  [...next.matchAll(/(?:'[^']*'|[^\s'])+/g)].map((match) => match[0].replaceAll("'", "")).slice(1);

type Case = [argv: string[], guide: string, next?: string];

describe("every error carries its next step", () => {
  it.each<Case>([
    [
      ["issues", "create", "--team", "CORE", "--title", "T", "--project", "Atlas"],
      "issues",
      "rumik projects list",
    ],
    [["issues", "list", "--team", "NOPE"], "issues", "rumik context --json"],
    [["issues", "list", "--bogus"], "issues", "rumik issues list --help"],
    [["docs", "get", "DOC-99"], "docs", "rumik docs list"],
    [["frobnicate"], "errors", "rumik --help"],
    [["guide", "billing"], "errors", "rumik guide"],
    [["issues", "create", "--team", "CORE", "--title", "T", "--body", "<b>x</b>"], "markdown"],
    [["import", "linear", "ENG-1", "--team", "CORE"], "import"],
  ])("%j", async (argv, guide, next?) => {
    const error = await errorOf(makeEnv(), argv);
    expect(error.guide).toBe(guide);
    expect(error.next).toBe(next);
  });

  it("points a refused scope at capabilities and keeps the fields it had", async () => {
    const server = new FakeServer();
    server.scopes = ["read"];
    const error = await errorOf(makeEnv({ server }), [
      "comments",
      "add",
      "CORE-11",
      "--body",
      "hi",
    ]);
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      reason: "scope",
      status: 403,
      guide: "permissions",
      next: "rumik capabilities",
    });
    expect(error.hint).toContain("rumik capabilities");
  });

  it("sends a conflict back to the diff of that issue", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.issues.get("CORE-11")!.issue.rev += 1;
    const error = await errorOf(env, ["issues", "update", "CORE-11", "--title", "New"]);
    expect(error.next).toBe("rumik issues diff CORE-11");
    expect(error.guide).toBe("issues");
  });

  it("offers no diff without a session: a refused start sends to get, which works", async () => {
    const env = makeEnv();
    env.server.holdLease("CORE-11");
    const error = await errorOf(env, ["issues", "start", "CORE-11"]);
    expect(error).toMatchObject({ code: "CONFLICT", reason: "leased" });
    expect(error.next).toBe("rumik issues get CORE-11");
    expect((await env.rumik(argvOf(error.next))).code).toBe(0);
  });

  it("offers no diff for an update refused without a session", async () => {
    const env = makeEnv();
    const error = await errorOf(env, [
      "issues",
      "update",
      "CORE-11",
      "--body",
      "New",
      "--base-rev",
      "99",
    ]);
    expect(error.code).toBe("CONFLICT");
    expect(error.next).toBe("rumik issues get CORE-11");
    expect((await env.rumik(argvOf(error.next))).code).toBe(0);
  });

  it("offers a diff that runs when finish meets a person's change", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { title: "Renamed" });
    const error = await errorOf(env, ["issues", "finish", "CORE-11"]);
    expect(error.next).toBe("rumik issues diff CORE-11");
    expect((await env.rumik(argvOf(error.next))).code).toBe(0);
  });

  it("without credentials, and with an unknown workspace", async () => {
    const none = await errorOf(makeEnv({ env: {} }), ["issues", "list", "--team", "CORE"]);
    expect(none).toMatchObject({ next: "rumik doctor", guide: "permissions" });
    const unknown = await errorOf(makeEnv({ env: {} }), ["issues", "list", "--workspace", "other"]);
    expect(unknown).toMatchObject({ next: "rumik auth status", guide: "errors" });
  });

  it("writes the same lines to stderr without --json", async () => {
    const r = await makeEnv().rumik(["docs", "get", "DOC-99"]);
    expect(r.err).toContain("next: rumik docs list\nguide: rumik guide docs\n");
  });
});

function importSetup(server = new FakeServer(), linear = fakeLinear()) {
  const env = makeEnv({
    server,
    env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: "lin_api_test_key" },
  });
  return (argv: string[]) => env.rumik(argv, { linearFetch: linear.fetch });
}

type Step = { code: string; message: string; guide: string; next?: string; issues: string[] };

describe("every import warning carries its next step", () => {
  const args = ["import", "linear", "ENG-1", "ENG-2", "--team", "CORE"];

  it("in a dry run, offers the command that removes the warning", async () => {
    const r = await importSetup()([...args, "--dry-run", "--json"]);
    const steps: Step[] = r.json.nextSteps;
    const warnings = [
      ...r.json.warnings,
      ...r.json.issues.flatMap((issue: { warnings: Step[] }) => issue.warnings),
    ];
    expect(new Set(steps.map((step) => step.message))).toEqual(
      new Set(warnings.map((warning: Step) => warning.message)),
    );
    for (const step of steps) if (step.next !== undefined) expectRunnable(step.next);
    const project = steps.find((step) => step.code === "project_missing")!;
    expect(project).toMatchObject({
      guide: "import",
      issues: ["ENG-2"],
      next: "rumik projects create --team CORE --name='Retired project'",
    });
    expect(steps.find((step) => step.code === "label_missing")).toMatchObject({
      issues: ["ENG-1"],
      next: "rumik capabilities",
    });
  });

  it("offers a create command that works for a project named like a flag", async () => {
    const server = new FakeServer();
    const linear = fakeLinear();
    const renamed: typeof linear.fetch = async (url, init) => {
      const response = await linear.fetch(url, init);
      const text = (await response.text()).replaceAll("Retired project", "--json");
      return new Response(text, { status: response.status, headers: response.headers });
    };
    const rumik = importSetup(server, { ...linear, fetch: renamed });
    const dry = await rumik([...args, "--dry-run", "--json"]);
    const project = (dry.json.nextSteps as Step[]).find((s) => s.code === "project_missing")!;
    expect(project.next).toBe("rumik projects create --team CORE --name='--json'");
    const created = await rumik(argvOf(project.next!));
    expect(created.err).toBe("");
    expect(created.code).toBe(0);
    expect(server.calledRoutes()).toContain("projects.create");
  });

  it("after writing, offers no command that a second run would ignore", async () => {
    const r = await importSetup()([...args, "--json"]);
    const project = (r.json.nextSteps as Step[]).find((s) => s.code === "project_missing")!;
    expect(project.next).toBeUndefined();
    expect(project.guide).toBe("import");
  });

  it("prints them as text, and on a failed issue", async () => {
    const rumik = importSetup();
    const r = await rumik([...args, "--dry-run"]);
    expect(r.out).toContain("next: rumik projects create --team CORE --name='Retired project'");
    expect(r.out).toContain("guide: rumik guide import");
    const missing = await rumik(["import", "linear", "ENG-99", "--team", "CORE", "--json"]);
    expect(missing.code).toBe(1);
    expect(missing.json.issues[0].error).toMatchObject({ code: "NOT_FOUND", guide: "import" });
  });
});

describe("a name inside a suggested command", () => {
  it("cannot end the argument or start a second command", () => {
    expect(shellQuote("Atlas")).toBe("'Atlas'");
    expect(shellQuote("a'; rm -rf $(pwd) `x`")).toBe("'a'\\''; rm -rf $(pwd) `x`'");
    expect(shellQuote("two\nlines")).toBeUndefined();
  });
});

describe("warnings outside errors", () => {
  it("doctor names the next step of a warning", async () => {
    const server = new FakeServer();
    server.scopes = ["read"];
    const r = await makeEnv({ server }).rumik(["doctor", "--json"]);
    const scopes = r.json.checks.find((check: { name: string }) => check.name === "scopes");
    expect(scopes).toMatchObject({
      status: "warn",
      guide: "permissions",
      next: "rumik capabilities",
    });
    const text = await makeEnv({ server }).rumik(["doctor"]);
    expect(text.out).toContain("next: rumik capabilities   guide: rumik guide permissions");
  });

  it("docs status and push name the topic of a refused file", async () => {
    const env = makeEnv();
    await env.rumik(["docs", "checkout", "./docs", "--team", "CORE"]);
    writeFileSync(join(env.cwd, "docs", "bad.md"), "<div>no</div>\n");
    const status = await env.rumik(["docs", "status", "./docs", "--json"]);
    const file = status.json.files.find((row: { status: string }) => row.status === "invalid");
    expect(file.guide).toBe("markdown");
    const push = await env.rumik(["docs", "push", "./docs"]);
    expect(push.out).toContain("guide: rumik guide markdown");
  });
});
