import { describe, expect, it } from "vitest";
import { parseCommand, problemsWith } from "./commandText";
import {
  ALL,
  CHILD,
  CLEAN,
  LABELS,
  PARENT,
  STATES,
  fakeLinear,
  type FakeLinearOptions,
} from "./fixtures/linear";
import { BASE, FakeServer, KEY, makeEnv } from "./harness";

type Warning = { code: string; message: string; field: string; guide: string; next?: string };
type Issue = {
  linear: string;
  result: string;
  key?: string;
  changesetId?: string;
  comments: { total: number; posted: number; skipped?: string };
  warnings: Warning[];
  repairs: { line: number; construct: string; action: string }[];
};

function setup(linearOptions: FakeLinearOptions = {}, server = new FakeServer()) {
  const env = makeEnv({
    server,
    env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: "lin_api_test_key" },
  });
  const linear = fakeLinear(linearOptions);
  const run = (argv: string[]) => env.rumik(argv, { linearFetch: linear.fetch });
  const importIssues = (...ids: string[]) =>
    run(["import", "linear", ...ids, "--team", "CORE", "--json"]);
  const dryRun = (...ids: string[]) =>
    run(["import", "linear", ...ids, "--team", "CORE", "--dry-run", "--json"]);
  return { env, server, run, importIssues, dryRun };
}

const only = (changes: object) => ({ issues: [{ ...CLEAN, ...changes }] });
const codes = (issue: Issue) => issue.warnings.map((warning) => warning.code);
const labelled = (...ids: string[]) => ({
  labels: { nodes: ids.map((id) => ({ id })), pageInfo: { hasNextPage: false, endCursor: null } },
});
const whole = ["import", "linear", "--from-team", "ENG", "--include-closed", "--team", "CORE"];

describe("exit code and lossless", () => {
  it("is 0 and lossless when nothing was lost, in a dry run and for real", async () => {
    const { run, importIssues, dryRun } = setup(only({}));
    for (const r of [await dryRun("ENG-5"), await importIssues("ENG-5")]) {
      expect(r.code).toBe(0);
      expect(r.json).toMatchObject({ lossless: true, summary: [], warnings: [], nextSteps: [] });
    }
    const dry = await run(["import", "linear", "ENG-5", "--team", "CORE", "--dry-run"]);
    expect(dry.out).toContain("Nothing would be lost.");
    const real = await setup(only({})).run(["import", "linear", "ENG-5", "--team", "CORE"]);
    expect(real.out).toContain("Nothing was lost.");
  });

  it("is 0 for a lossy dry run and 1 for the same lossy real run", async () => {
    const { importIssues, dryRun } = setup();
    const dry = await dryRun("ENG-1");
    expect(dry.code).toBe(0);
    expect(dry.json.lossless).toBe(false);
    const real = await importIssues("ENG-1");
    expect(real.code).toBe(1);
    expect(real.json.lossless).toBe(false);
    expect(real.json.issues[0].result).toBe("created");
  });

  it("is 1 for a failure, also in a dry run", async () => {
    const { run } = setup(only({}));
    const r = await run(["import", "linear", "ENG-99", "--team", "CORE", "--dry-run"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Not lossless: see the failures below.");
  });
});

describe("warnings are data", () => {
  it("carry a code, a message, the field and the next step, and are counted by code", async () => {
    const { dryRun } = setup();
    const r = await dryRun("ENG-1", "ENG-2");
    const [parent] = r.json.issues as Issue[];
    expect(parent!.warnings).toContainEqual({
      code: "label_missing",
      field: "labels",
      message: 'Label "Mystery" does not exist in Rumik; it was left off',
      guide: "import",
      next: "rumik capabilities",
    });
    expect(r.json.summary).toContainEqual({
      code: "label_missing",
      count: 1,
      issues: ["ENG-1"],
    });
    expect(r.json.summary).toContainEqual({
      code: "project_missing",
      count: 1,
      issues: ["ENG-2"],
    });
  });

  it("puts the summary first in the text, one line per distinct warning", async () => {
    const issues = Array.from({ length: 40 }, (_, i) => ({
      ...CLEAN,
      id: `i-${i}`,
      identifier: `ENG-${100 + i}`,
      createdAt: `2026-01-10T09:${String(i).padStart(2, "0")}:00.000Z`,
      ...labelled("l-mystery"),
    }));
    const { run } = setup({ issues });
    const r = await run(["import", "linear", "--from-team", "ENG", "--team", "CORE", "--dry-run"]);
    const lines = r.out.split("\n");
    expect(lines[1]).toBe("Not lossless. What would be lost or changed, by kind:");
    expect(lines[2]).toBe("  label_missing: 40");
    expect(lines[3]).toMatch(
      /^ {4}40x Label "Mystery" does not exist in Rumik; it was left off \(ENG-100, .*…\)$/,
    );
    expect(r.out.indexOf("label_missing: 40")).toBeLessThan(r.out.indexOf("would create"));
  });

  it("keeps each next command alone on its line, so the line can be pasted", async () => {
    const { run, server } = setup();
    const r = await run(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE", "--dry-run"]);
    const commands = r.out
      .split("\n")
      .filter((line) => line.startsWith("next: "))
      .map((line) => line.slice("next: ".length));
    expect(commands).toContain("rumik projects create --team CORE --name='Retired project'");
    for (const command of commands) {
      expect(command).not.toContain("ENG-");
      expect(problemsWith(parseCommand(command)!), command).toEqual([]);
      const argv = [...command.matchAll(/(?:'[^']*'|[^\s'])+/g)]
        .map((match) => match[0].replaceAll("'", ""))
        .slice(1);
      expect((await run(argv)).code, command).toBe(0);
    }
    expect(server.callsTo("projects.create")).toHaveLength(1);
  });
});

describe("description repairs", () => {
  it("lists each one with its line, construct and action", async () => {
    const description = "<!-- marker -->\n\nShip it from <date>.\n\n- notes\n- [ ] tag it";
    const { run, dryRun } = setup(only({ description }));
    const r = await dryRun("ENG-5");
    const [issue] = r.json.issues as Issue[];
    expect(issue!.repairs).toEqual([
      { line: 1, construct: "htmlComment", action: "removed" },
      { line: 3, construct: "html", action: "escaped as text" },
      { line: 5, construct: "taskListMixed", action: "split into 2 lists" },
    ]);
    expect(codes(issue!)).toEqual(["html_comment_removed"]);
    const text = await run(["import", "linear", "ENG-5", "--team", "CORE", "--dry-run"]);
    expect(text.out).toContain("ENG-5: repair at line 5, taskListMixed: split into 2 lists");
  });

  it("does not call a repair that keeps the text a loss", async () => {
    const { importIssues } = setup(only({ description: "Ship it from <date>." }));
    const r = await importIssues("ENG-5");
    expect(r.code).toBe(0);
    expect(r.json.lossless).toBe(true);
    expect(r.json.issues[0].repairs).toHaveLength(1);
  });

  it.each([
    ["<span>Draft</span> notes.", "description_as_code", "The whole description"],
    ["## Release\n\n<span>Draft</span> notes.", "description_block_as_code", "Part of"],
    ["```\nreal code\n```\n\n<span>Draft</span> notes.", "description_block_as_code", "Part of"],
  ])("says whether all or part of %j was kept as code", async (description, code, start) => {
    const { dryRun } = setup(only({ description }));
    const [issue] = (await dryRun("ENG-5")).json.issues as Issue[];
    expect(codes(issue!)).toEqual([code]);
    expect(issue!.warnings[0]!.message.startsWith(start)).toBe(true);
  });
});

describe("footnotes and references past the repair's size budget", () => {
  const url = `https://example.com/${"a".repeat(10_000)}`;
  const footnote = "word ".repeat(3_000);

  it.each([
    ["reference links", `${"[see][r] ".repeat(20)}\n\n[r]: ${url}`, "linkReference"],
    ["a footnote", `${"Text[^n] ".repeat(20)}\n\n[^n]: ${footnote}`, "footnoteReference"],
  ])("warns once and lists each repair, for %s", async (_, description, construct) => {
    const { dryRun } = setup(only({ description }));
    const r = await dryRun("ENG-5");
    const [issue] = r.json.issues as Issue[];
    expect(codes(issue!)).toEqual(["description_references_left"]);
    expect(issue!.repairs).toContainEqual({
      line: 1,
      construct,
      action: "left as text, over the size limit",
    });
    expect(r.json.lossless).toBe(false);
  });

  it("still says the whole description is code when definitions follow the footer", async () => {
    const description = `<span>x</span> ${"[see][r] ".repeat(20)}\n\n[r]: ${url}`;
    const { dryRun } = setup(only({ description }));
    const [issue] = (await dryRun("ENG-5")).json.issues as Issue[];
    expect(codes(issue!)[0]).toBe("description_as_code");
  });
});

describe("losses that were silent", () => {
  it("warns about a label id Linear does not list", async () => {
    const { dryRun } = setup(only(labelled("l-bug", "l-ghost")));
    const [issue] = (await dryRun("ENG-5")).json.issues as Issue[];
    expect(issue!.warnings).toMatchObject([
      { code: "label_unknown", message: expect.stringContaining("l-ghost") },
    ]);
  });

  it("warns that a label group is not kept", async () => {
    const labels = [
      ...LABELS.filter((label) => label.id !== "l-api"),
      { id: "l-area", name: "Area", color: "#4ea7fc", isGroup: true, team: null },
      { ...LABELS[1]!, parent: { id: "l-area" } },
    ];
    const { importIssues } = setup({ ...only(labelled("l-api")), labels });
    const r = await importIssues("ENG-5");
    expect(r.code).toBe(1);
    expect(r.json.issues[0].mapped.labels).toEqual(["API"]);
    expect(r.json.issues[0].warnings).toMatchObject([
      {
        code: "label_group_dropped",
        message: expect.stringContaining('the Linear label group "Area"'),
      },
    ]);
  });

  it.each([
    ["QA", "started", "status_replaced", '"In Progress" was used', "In Progress"],
    ["Duplicate", "duplicate", "status_replaced", '"Canceled" was used', "Canceled"],
    ["Triage", "triage", "status_defaulted", "the team's default status was used", null],
  ])("says which status replaced %s", async (name, type, code, says, used) => {
    const { dryRun } = setup({
      ...only({ state: { id: "s-x", type } }),
      states: [...STATES, { id: "s-x", name, type, team: { id: "t-eng" } }],
    });
    const [issue] = (await dryRun("ENG-5")).json.issues as (Issue & {
      mapped: { status: string | null };
    })[];
    expect(issue!.mapped.status).toBe(used);
    expect(issue!.warnings).toMatchObject([
      { code, field: "status", message: expect.stringContaining(says) },
    ]);
  });
});

describe("a second run", () => {
  it("says existing, not created, and that it changed nothing", async () => {
    const { server, run, importIssues } = setup(only(labelled("l-mystery")));
    const first = await importIssues("ENG-5");
    expect(first.json.issues[0].result).toBe("created");
    server.teamLabels.set("CORE", [
      { id: "lb-mystery", name: "Mystery", color: "#f2c94c", scopeKey: "team:team-core" },
    ]);
    server.now += 120_000;
    const second = await importIssues("ENG-5");
    expect(second.code).toBe(1);
    expect(second.json.lossless).toBe(false);
    const [issue] = second.json.issues as Issue[];
    expect(issue!.result).toBe("existing");
    expect(issue!.key).toBe(first.json.issues[0].key);
    expect(codes(issue!)).toEqual(["issue_existing"]);
    const text = await run(["import", "linear", "ENG-5", "--team", "CORE"]);
    expect(text.out).toContain("1 issue(s) (1 already there)");
    expect(text.out).toContain(`${issue!.key} (existing)`);
    expect(text.out).not.toContain("created)");
  });

  it.each([
    ["in the Trash", false],
    ["purged", true],
  ])("says deleted for an issue %s, and posts it no comment", async (_, purge) => {
    const { server, run, importIssues } = setup(only({}));
    const first = await importIssues("ENG-5");
    server.deleteIssue(first.json.issues[0].key, { purge });
    const posted = server.callsTo("comments.create").length;
    const second = await importIssues("ENG-5");
    expect(second.code).toBe(1);
    const [issue] = second.json.issues as Issue[];
    expect(issue).toMatchObject({ result: "deleted", comments: { posted: 0, total: 3 } });
    expect(codes(issue!)).toEqual(["issue_deleted"]);
    expect(server.callsTo("comments.create")).toHaveLength(posted);
    const text = await run(["import", "linear", "ENG-5", "--team", "CORE"]);
    expect(text.out).toContain("1 deleted in Rumik");
  });

  it("does not link a sub-issue to a deleted parent", async () => {
    const { server, importIssues } = setup();
    const first = await importIssues("ENG-1");
    server.deleteIssue(first.json.issues[0].key);
    const r = await importIssues("ENG-1", "ENG-2");
    const child = r.json.issues[1] as Issue;
    expect(child.warnings.map((w) => w.message)).toContain(
      "The parent issue is deleted in Rumik; the sub-issue link was dropped",
    );
    expect(server.callsTo("issues.create").at(-1)!.body.parentIssueId).toBeUndefined();
  });

  it("says existing for a draft of an earlier run", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const { importIssues } = setup(only({}), server);
    const first = await importIssues("ENG-5");
    expect(first.json.issues[0].result).toBe("draft");
    const [issue] = (await importIssues("ENG-5")).json.issues as Issue[];
    expect(issue).toMatchObject({
      result: "existing",
      changesetId: first.json.issues[0].changesetId,
    });
  });

  it("with a server that sends neither, says created or already there", async () => {
    const server = new FakeServer();
    server.reportsReplays = false;
    server.missingRoutes.add("labels.create");
    const { run, importIssues } = setup(only({}), server);
    const first = await importIssues("ENG-5");
    expect(first.code).toBe(0);
    expect(first.json.issues[0].result).toBe("created_or_existing");
    expect(first.json.notes[0]).toContain("does not say which issues were already there");
    const text = await run(["import", "linear", "ENG-5", "--team", "CORE"]);
    expect(text.out).toContain("1 created or already there");
    expect(text.out).toContain("(created or already there)");
  });
});

describe("scopes", () => {
  const withScopes = (...scopes: string[]) => {
    const server = new FakeServer();
    server.scopes = scopes;
    return server;
  };

  it("lists the ones a dry run finds missing and says what becomes of the issues", async () => {
    const { run, dryRun } = setup(only({}), withScopes("read", "drafts:write"));
    const r = await dryRun("ENG-5");
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ missingScopes: ["publish"], lossless: false });
    expect(r.json.warnings).toMatchObject([
      { code: "drafts_only", message: expect.stringContaining("comments are not posted") },
    ]);
    const text = await run(["import", "linear", "ENG-5", "--team", "CORE", "--dry-run"]);
    expect(text.out).toContain("Scopes the real run needs and this key lacks: publish.");
    expect(text.out).toContain("issues become private drafts and comments are not posted");
  });

  it("names every missing scope of a read-only key", async () => {
    const { dryRun } = setup(only({}), withScopes("read"));
    const r = await dryRun("ENG-5");
    expect(r.json.missingScopes).toEqual(["drafts:write", "publish"]);
    expect(r.json.summary.map((row: { code: string }) => row.code)).toEqual([
      "scope_missing",
      "drafts_only",
    ]);
  });

  it("marks a description over the private draft limit, only without publish", async () => {
    const big = only({ description: "word ".repeat(20_000) });
    const drafts = await setup(big, withScopes("read", "drafts:write")).dryRun("ENG-5");
    expect(codes(drafts.json.issues[0])).toEqual(["description_over_draft_limit"]);
    const live = await setup(big).dryRun("ENG-5");
    expect(live.json).toMatchObject({ missingScopes: [], lossless: true });
  });
});

describe("a workspace cap", () => {
  it("stops at once, says what was written and continues on the next run", async () => {
    const server = new FakeServer();
    server.issueCap = 1;
    const { run } = setup({ issues: ALL }, server);
    const r = await run([...whole, "--json"]);
    expect(r.code).toBe(3);
    expect(server.callsTo("issues.create")).toHaveLength(2);
    expect(r.json.stopped).toEqual({
      code: "TRIAL_LIMIT_REACHED",
      message: "The workspace reached its issue limit.",
      at: "ENG-2",
      written: 1,
      notWritten: 3,
    });
    expect(r.json.issues.map((i: Issue) => i.result)).toEqual([
      "created",
      "not_written",
      "not_written",
      "not_written",
    ]);
    expect(r.json.lossless).toBe(false);
    const text = await run(whole);
    expect(text.out).toContain("STOPPED at ENG-2: TRIAL_LIMIT_REACHED");
    expect(text.out).toContain("0 issue(s) written, 3 not written.");
    expect(text.out).toContain("run the same command again");
    expect(text.out).toContain("What was or will be lost or changed");

    server.issueCap = undefined;
    const next = await run([...whole, "--json"]);
    expect(next.json.stopped).toBeUndefined();
    expect(next.json.issues.map((i: Issue) => i.result)).toEqual([
      "existing",
      "created",
      "created",
      "created",
    ]);
  });

  it("stops in the middle of an issue's comments", async () => {
    const server = new FakeServer();
    server.commentCap = 1;
    const { run } = setup({ issues: [PARENT, CHILD] }, server);
    const r = await run(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE", "--json"]);
    expect(r.code).toBe(3);
    expect(server.callsTo("comments.create")).toHaveLength(2);
    expect(server.callsTo("issues.create")).toHaveLength(1);
    expect(r.json.stopped).toMatchObject({
      code: "QUOTA_EXCEEDED",
      at: "ENG-1",
      written: 1,
      notWritten: 1,
    });
    expect(r.json.issues[0]).toMatchObject({ result: "created", comments: { posted: 1 } });
    expect(codes(r.json.issues[0])).toContain("stopped_at_cap");
  });
});

describe("the Linear side", () => {
  it("says a key may be limited to some teams, and where to change it", async () => {
    const { run } = setup();
    const r = await run(["import", "linear", "--from-team", "NOPE", "--team", "CORE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("may be limited to some teams");
    expect(r.err).toContain("Settings > Security & access");
  });

  it("never writes or prints an email address", async () => {
    const comment = (id: string, name: string | null) => ({
      id,
      body: `Comment ${id}`,
      createdAt: "2026-01-11T09:05:00.000Z",
      parent: null,
      user: { name, email: "sam@example.com" },
    });
    const { server, run } = setup(
      only({
        assignee: { email: "sam@example.com" },
        comments: {
          nodes: [
            comment("e-1", null),
            comment("e-2", "sam@example.com"),
            comment("e-3", "Sam Lee <sam@example.com>"),
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      }),
    );
    const outputs = [];
    for (const extra of [["--dry-run"], ["--dry-run", "--json"], ["--json"], []]) {
      outputs.push(await run(["import", "linear", "ENG-5", "--team", "CORE", ...extra]));
    }
    const bodies = server.callsTo("comments.create").map((call) => String(call.body.body));
    expect(bodies.slice(0, 3).map((body) => body.split(" on ")[0])).toEqual([
      "_Originally posted by an unknown Linear user",
      "_Originally posted by an unknown Linear user",
      "_Originally posted by Sam Lee",
    ]);
    const everything = outputs.map((r) => r.out + r.err).join("") + JSON.stringify(server.calls);
    expect(everything).not.toContain("example.com");
  });
});
