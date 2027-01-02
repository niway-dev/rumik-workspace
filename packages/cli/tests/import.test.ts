import { describe, expect, it } from "vitest";
import { BASE, FakeServer, KEY, makeEnv } from "./harness";
import { fakeLinear, PARENT } from "./fixtures/linear";

const LINEAR_KEY = "lin_api_test_key";

function setup(options: { server?: FakeServer; linearKey?: string | undefined } = {}) {
  const env = makeEnv({
    ...(options.server === undefined ? {} : { server: options.server }),
    env: {
      RUMIK_URL: BASE,
      RUMIK_API_KEY: KEY,
      ...("linearKey" in options
        ? { LINEAR_API_KEY: options.linearKey }
        : { LINEAR_API_KEY: LINEAR_KEY }),
    },
  });
  const linear = fakeLinear();
  const rumik = (argv: string[]) => env.rumik(argv, { linearFetch: linear.fetch });
  return { env, linear, rumik, server: env.server };
}

const body = (call: { body: any }) => call.body;
const docText = (doc: unknown): string => JSON.stringify(doc);
const messages = (row: { warnings: { message: string }[] }): string[] =>
  row.warnings.map((warning) => warning.message);

describe("rumik import linear: one issue", () => {
  it("creates the issue with its mapped fields, the Linear footer and every comment in order", async () => {
    const { rumik, server, linear } = setup();
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.dryRun).toBe(false);
    expect(r.json.issues).toHaveLength(1);
    const [issue] = r.json.issues;
    expect(issue).toMatchObject({
      linear: "ENG-1",
      result: "created",
      comments: { total: 3, posted: 3, failed: 0 },
      mapped: {
        status: "In Progress",
        priority: 2,
        labels: ["Bug", "API"],
        project: "Importer",
        parent: null,
      },
    });
    expect(issue.key).toMatch(/^CORE-\d+$/);
    expect(messages(issue)).toEqual([
      "The assignee was not imported (the agent API cannot look up members)",
      'Label "Mystery" does not exist in Rumik; it was left off',
    ]);

    const [create] = server.callsTo("issues.create").map(body);
    expect(create).toMatchObject({
      teamKey: "CORE",
      title: "Parent issue",
      statusId: "st-progress",
      priority: 2,
      labelIds: ["lb-bug", "lb-api"],
      projectId: "pr-importer",
      estimate: 3,
      dueDate: "2026-03-10",
      startDate: "2026-02-01",
    });
    const description = docText(JSON.parse(create.descriptionJson));
    expect(description).toContain("Imported from Linear: ");
    expect(description).toContain("https://linear.app/acme/issue/ENG-1/parent");
    expect(description).toContain("docs");

    // Comments are posted oldest first, each with who wrote it and when, in UTC.
    const comments = server.callsTo("comments.create").map(body);
    expect(comments.map((c) => c.body)).toEqual([
      "_Originally posted by Marta Ríos on 2026-01-11 09:05 UTC_\n\nComment c-1",
      "_Originally posted by an unknown Linear user on 2026-01-12 09:00 UTC_\n\nComment c-2",
      "_Originally posted by Zed on 2026-01-14 09:00 UTC_\n\nComment c-4",
    ]);
    // A reply points at the Rumik comment its parent became.
    const stored = server.issues.get(issue.key)!.comments;
    expect(comments[1]!.parentCommentId).toBe(stored[0]!.id);
    expect(comments[0]!.parentCommentId).toBeUndefined();

    // Linear got the key as is, and was only read.
    expect(linear.requests.every((q) => q.authorization === LINEAR_KEY)).toBe(true);
    expect(linear.requests.every((q) => !q.query.includes("mutation"))).toBe(true);
  });

  it("accepts a lower-case identifier and ignores a repeated one", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "eng-1", "ENG-1", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.issues.map((i: { linear: string }) => i.linear)).toEqual(["ENG-1"]);
    expect(server.callsTo("issues.create")).toHaveLength(1);
  });

  it("prints a readable summary without --json", async () => {
    const { rumik } = setup();
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Linear to CORE: 1 issue(s) (1 created).");
    expect(r.out).toMatch(/ENG-1\s+CORE-\d+\s+Parent issue\s+3\/3 comment\(s\)/);
    expect(r.err).toContain("[1/1] ENG-1 Parent issue");
  });
});

describe("rumik import linear: Markdown the editor does not hold", () => {
  const importDescription = async (description: string) => {
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: LINEAR_KEY },
    });
    const linear = fakeLinear({ issues: [{ ...PARENT, description }] });
    const result = await env.rumik(["import", "linear", "ENG-1", "--team", "CORE", "--json"], {
      linearFetch: linear.fetch,
    });
    const [create] = env.server.callsTo("issues.create").map(body);
    return {
      result,
      warnings: messages(result.json.issues[0]),
      blocks: JSON.parse(create.descriptionJson).content as { type: string }[],
    };
  };

  it("keeps the formatting around a placeholder, a comment and a mixed list", async () => {
    const { result, warnings, blocks } = await importDescription(
      "<!-- marker -->\n\n## Release\n\nShip **it** from <date>.\n\n- notes\n- [ ] tag it",
    );
    expect(result.code).toBe(1);
    expect(blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "taskList",
      "horizontalRule",
      "paragraph",
    ]);
    expect(docText(blocks)).toContain("<date>");
    expect(warnings).toContain("HTML comments were removed from the description");
    expect(warnings.join()).not.toContain("code block");
  });

  it("drops a URL it does not import, keeps the text and says so", async () => {
    const { warnings, blocks } = await importDescription("Read [the note](javascript:alert(1)).");
    expect(docText(blocks)).toContain("Read the note.");
    expect(docText(blocks)).not.toContain("javascript:");
    expect(warnings).toContain(
      "Links or images whose URL is not http, https, mailto or relative were removed from the description; their text stays",
    );
  });

  it("leaves references as written past the size limit and says so", async () => {
    const url = `https://example.com/${"a".repeat(10_000)}`;
    const { result, warnings, blocks } = await importDescription(
      `${"[see][r] ".repeat(20)}\n\n[r]: ${url}`,
    );
    expect(result.code).toBe(1);
    expect(docText(blocks)).toContain("[see][r]");
    expect(warnings).toContain(
      "Some footnotes or reference links were left as written, because writing each one inline would make the description too large",
    );
  });

  it("keeps one block as code and says so", async () => {
    const { warnings, blocks } = await importDescription(
      "## Release\n\n<span>Draft</span> notes.\n\n- kept",
    );
    expect(blocks.map((block) => block.type)).toEqual([
      "heading",
      "codeBlock",
      "bulletList",
      "horizontalRule",
      "paragraph",
    ]);
    expect(warnings).toContain(
      "Part of the description could not be converted from Markdown and was kept as a code block",
    );
  });
});

describe("rumik import linear: several issues", () => {
  it("creates the parent first and links the sub-issue to it, whatever the order given", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "ENG-2", "ENG-1", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.issues.map((i: { linear: string }) => i.linear)).toEqual(["ENG-1", "ENG-2"]);
    const [parent, child] = server.callsTo("issues.create").map(body);
    expect(parent.title).toBe("Parent issue");
    expect(child.title).toBe("Child issue");
    expect(child.parentIssueId).toBe(parent.issueId);
    expect(r.json.issues[1].mapped.parent).toBe("ENG-1");
  });

  it("reports what had no Rumik counterpart and still imports the issue", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE", "--json"]);
    const child = r.json.issues[1];
    expect(child.result).toBe("created");
    expect(messages(child)).toEqual([
      "Estimate 0.5 is not a whole number; it was dropped",
      "The issue started after its due date; the start date was dropped",
      'Project "Retired project" does not exist in Rumik; the project was left empty',
      'Linear status "Triage" (triage) has no Rumik counterpart; the team\'s default status was used',
    ]);
    const sent = server.callsTo("issues.create").map(body)[1];
    expect(sent.statusId).toBeUndefined();
    expect(sent.estimate).toBeUndefined();
    expect(sent.startDate).toBeUndefined();
    expect(sent.projectId).toBeUndefined();
    expect(r.json.summary).toContainEqual({
      code: "assignee_not_imported",
      count: 1,
      issues: ["ENG-1"],
    });
  });

  it("maps a state by name first, then by category", async () => {
    const { rumik, server } = setup();
    await rumik(["import", "linear", "ENG-3", "--team", "CORE", "--json"]);
    // "Done" exists in the team by name.
    expect(server.callsTo("issues.create").map(body)[0].statusId).toBe("st-done");
  });

  it("drops the parent link when the parent is not part of the import", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "ENG-2", "--team", "CORE", "--json"]);
    expect(r.json.issues[0].mapped.parent).toBeNull();
    expect(messages(r.json.issues[0])).toContain(
      "The parent issue is not part of this import; the sub-issue link was dropped",
    );
    expect(server.callsTo("issues.create").map(body)[0].parentIssueId).toBeUndefined();
  });
});

describe("rumik import linear: a whole team", () => {
  it("imports the open issues of the team, parents first, and leaves closed ones out", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "--from-team", "ENG", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.source).toBe("team");
    expect(r.json.issues.map((i: { linear: string }) => i.linear)).toEqual(["ENG-1", "ENG-2"]);
    expect(server.callsTo("issues.create")).toHaveLength(2);
  });

  it("--include-closed also imports completed and canceled issues", async () => {
    const { rumik, server } = setup();
    const r = await rumik([
      "import",
      "linear",
      "--from-team",
      "eng",
      "--include-closed",
      "--team",
      "CORE",
      "--json",
    ]);
    expect(r.code).toBe(1);
    expect(r.json.issues.map((i: { linear: string }) => i.linear)).toEqual([
      "ENG-1",
      "ENG-2",
      "ENG-3",
      "ENG-4",
    ]);
    const duplicate = r.json.issues.find((i: { linear: string }) => i.linear === "ENG-4");
    expect(duplicate.mapped.status).toBe("Canceled");
    expect(duplicate.warnings).toMatchObject([{ code: "status_replaced" }]);
    const created = server.callsTo("issues.create").map(body);
    expect(created.find((call) => call.title === "Duplicate issue")?.statusId).toBe("st-canceled");
  });

  it("names the Linear teams when the key is unknown", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "--from-team", "NOPE", "--team", "CORE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Linear has no team with key NOPE. Linear teams: ENG, OPS.");
    expect(server.callsTo("issues.create")).toHaveLength(0);
  });
});

describe("rumik import linear: --dry-run", () => {
  it("reads Linear and prints the plan without writing anything to Rumik", async () => {
    const { rumik, server } = setup();
    const r = await rumik([
      "import",
      "linear",
      "--from-team",
      "ENG",
      "--team",
      "CORE",
      "--dry-run",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json.dryRun).toBe(true);
    expect(r.json.issues.map((i: { result: string }) => i.result)).toEqual(["planned", "planned"]);
    expect(r.json.issues[1].mapped.parent).toBe("ENG-1");
    expect(r.json.issues[0].comments.total).toBe(3);
    expect(server.calledRoutes().filter((route) => route.endsWith(".create"))).toEqual([]);
    expect(r.err).toBe("");
  });

  it("says in the text output that nothing was written", async () => {
    const { rumik } = setup();
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE", "--dry-run"]);
    expect(r.out).toContain("Dry run, nothing written.");
    expect(r.out).toContain("would create");
  });
});

describe("rumik import linear: running it again", () => {
  it("replays every write instead of duplicating issues and comments", async () => {
    const { rumik, server } = setup();
    const argv = ["import", "linear", "--from-team", "ENG", "--team", "CORE", "--json"];
    const first = await rumik(argv);
    const issues = server.issues.size;
    const commentsOf = (key: string) => server.issues.get(key)!.comments.length;
    const second = await rumik(argv);
    expect(second.code).toBe(1);
    expect(server.issues.size).toBe(issues);
    expect(second.json.issues.map((i: { key: string }) => i.key)).toEqual(
      first.json.issues.map((i: { key: string }) => i.key),
    );
    expect(commentsOf(first.json.issues[0].key)).toBe(3);
    // The same ids went over the wire both times.
    const ops = server.callsTo("issues.create").map((c) => c.body.operationId);
    expect(ops[0]).toBe(ops[2]);
    expect(ops[1]).toBe(ops[3]);
  });
});

describe("rumik import linear: failures", () => {
  it("fails with exit 1 for an identifier Linear does not have, and still imports the others", async () => {
    const { rumik, server } = setup();
    const r = await rumik(["import", "linear", "ENG-1", "ENG-99", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    const missing = r.json.issues.find((i: { linear: string }) => i.linear === "ENG-99");
    expect(missing).toMatchObject({ result: "failed", error: { code: "NOT_FOUND" } });
    expect(server.callsTo("issues.create")).toHaveLength(1);
  });

  it("rejects an identifier that is not one before reading anything", async () => {
    const { rumik, linear } = setup();
    const r = await rumik(["import", "linear", "not-an-id", "--team", "CORE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('"not-an-id" is not a Linear issue identifier');
    expect(linear.requests).toHaveLength(0);
  });

  it("keeps going when one issue is refused, and drops the link to the parent that failed", async () => {
    const { rumik, server } = setup();
    server.failOnce.set(
      "issues.create",
      new Response(
        JSON.stringify({ error: { code: "VALIDATION", message: "Title is too long.", data: {} } }),
        { status: 400 },
      ),
    );
    const r = await rumik(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.issues[0]).toMatchObject({
      linear: "ENG-1",
      result: "failed",
      error: { code: "VALIDATION", message: "Title is too long." },
    });
    expect(r.json.issues[1].result).toBe("created");
    expect(messages(r.json.issues[1])).toContain(
      "The parent issue is not part of this import; the sub-issue link was dropped",
    );
  });

  it("counts a comment that could not be posted and exits 1", async () => {
    const { rumik, server } = setup();
    server.failOnce.set(
      "comments.create",
      new Response(
        JSON.stringify({ error: { code: "VALIDATION", message: "Too long.", data: {} } }),
        { status: 400 },
      ),
    );
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.issues[0].comments).toMatchObject({ total: 3, posted: 2, failed: 1 });
  });

  it("stops on a permission error and says how to continue", async () => {
    const { rumik, server } = setup();
    server.failOnce.set(
      "issues.create",
      new Response(
        JSON.stringify({
          error: { code: "FORBIDDEN", message: "No access.", data: { reason: "access" } },
        }),
        { status: 403 },
      ),
    );
    const r = await rumik(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("Stopped at ENG-1: 0 issue(s) were already written.");
    expect(server.callsTo("issues.create")).toHaveLength(1);
  });

  it("asks for LINEAR_API_KEY before any request", async () => {
    const { rumik, linear, server } = setup({ linearKey: undefined });
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("LINEAR_API_KEY is not set");
    expect(linear.requests).toHaveLength(0);
    expect(server.calls).toHaveLength(0);
  });

  it("reports a Linear key Linear refuses as a usage problem, not a Rumik one", async () => {
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: "bad" },
    });
    const denied = fakeLinear({ status: 401 });
    const r = await env.rumik(["import", "linear", "ENG-1", "--team", "CORE"], {
      linearFetch: denied.fetch,
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain("Linear refused the API key");
    expect(env.server.callsTo("issues.create")).toHaveLength(0);
  });

  it("reports a Linear that cannot be reached", async () => {
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: LINEAR_KEY },
    });
    const r = await env.rumik(["import", "linear", "ENG-1", "--team", "CORE"], {
      linearFetch: async () => {
        throw new Error("socket closed");
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("Could not reach Linear: socket closed");
  });
});

describe("rumik import linear: the command line", () => {
  it.each([
    [["import", "linear", "--team", "CORE"], "Name what to import"],
    [["import", "linear", "ENG-1", "--from-team", "ENG", "--team", "CORE"], "not both"],
    [
      ["import", "linear", "ENG-1", "--include-closed", "--team", "CORE"],
      "only applies to --from-team",
    ],
    [["import", "linear", "ENG-1"], "Missing --team"],
    [["import", "linear", "ENG-1", "--team", "NOPE"], "The key has no team NOPE"],
  ])("%j is a usage error (exit 2)", async (argv, message) => {
    const { rumik } = setup();
    const r = await rumik(argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(message);
  });

  it("lists the Rumik teams the key can use when --team is missing", async () => {
    const { rumik } = setup();
    const r = await rumik(["import", "linear", "ENG-1"]);
    expect(r.err).toContain("CORE");
  });

  it("is documented in --help", async () => {
    const { rumik } = setup();
    const r = await rumik(["import", "linear", "--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--from-team");
    expect(r.out).toContain("--dry-run");
  });
});

describe("rumik import linear: a key without publish", () => {
  it("stages the issues as private drafts and posts no comment", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const { rumik } = setup({ server });
    const r = await rumik(["import", "linear", "ENG-1", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json.draftsOnly).toBe(true);
    expect(r.json.issues[0]).toMatchObject({ result: "draft", comments: { posted: 0, total: 3 } });
    expect(r.json.issues[0].changesetId).toMatch(/^cs-/);
    expect(messages(r.json)[0]).toContain("no publish scope");
    expect(server.callsTo("comments.create")).toHaveLength(0);
  });

  it("does not link a sub-issue to a parent that is still a draft", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const { rumik } = setup({ server });
    const r = await rumik(["import", "linear", "ENG-1", "ENG-2", "--team", "CORE", "--json"]);
    expect(r.code).toBe(1);
    expect(server.callsTo("issues.create").map(body)[1].parentIssueId).toBeUndefined();
  });
});
