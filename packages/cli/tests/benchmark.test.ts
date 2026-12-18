import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeLinear, PARENT } from "./fixtures/linear";
import { BASE, KEY, makeEnv, type Env, type Result } from "./harness";

/**
 * The benchmark of the first minute: the real case a person or an agent brings to the CLI, an
 * issue with a description and six comments, a spec document that links back to the issue with
 * `[[KEY]]`, and the issue's `specDoc` pointing at the document. The budget is the point: at most
 * three commands, and no ProseMirror JSON written by hand (the CLI converts Markdown).
 */
const MAX_COMMANDS = 3;

const DESCRIPTION = [
  "# Search is slow",
  "",
  "Searching a large workspace takes **seconds**.",
  "",
  "> [!WARNING]",
  "> Do not index private drafts.",
  "",
  "| Size | Latency |",
  "| ---- | ------- |",
  "| 1k   | 40 ms   |",
  "| 100k | 3 s     |",
  "",
  "- [ ] measure",
  "- [ ] add an index",
  "",
].join("\n");

const COMMENTS = [
  "Reproduced on 100k issues.",
  "The scan is linear: see `searchIssues`.",
  "> [!NOTE]\n> The title index is already cheap.",
  "Proposal: a trigram index on the title.",
  "Agreed, I will write the spec.",
  "Spec first, then the implementation.",
];

const specFor = (key: string) =>
  [
    `# Search index spec`,
    "",
    `Solves [[${key}]]: a trigram index on the title.`,
    "",
    "> [!IMPORTANT]",
    "> Bodies are online only, so only titles are indexed.",
    "",
    "| Option | Cost |",
    "| ------ | ---- |",
    "| Trigram | low |",
    "",
  ].join("\n");

/** Counts every `rumik` invocation, which is the number the benchmark is about. */
function counted(env: Env, extra: Parameters<Env["rumik"]>[1] = {}) {
  const commands: string[][] = [];
  const rumik = async (argv: string[]): Promise<Result> => {
    commands.push(argv);
    return env.rumik(argv, extra);
  };
  return { rumik, commands };
}

const pmFree = (text: string) => !/"type"\s*:\s*"(doc|paragraph|text)"/.test(text);

function expectLinkedBothWays(env: Env, issueKey: string, docKey: string, specText: string) {
  const issue = env.server.issues.get(issueKey)!.issue;
  const doc = env.server.docs.get(docKey)!;
  // Issue to document: the issue's spec doc is the document.
  // (The fake server derives the id it stores for a link from the document's number.)
  expect(issue.specDocId).toBe(`doc-${doc.doc.number}`);
  // Document to issue: the body holds a wiki link node for the issue key, made from `[[KEY]]`.
  const nodes: { type?: string; attrs?: { key?: string } }[] = [];
  const walk = (node: any) => {
    nodes.push(node);
    for (const child of node?.content ?? []) walk(child);
  };
  walk(doc.content);
  expect(nodes.some((n) => n.type === "wikiLink" && n.attrs?.key === issueKey)).toBe(true);
  expect(specText).toContain(`[[${issueKey}]]`);
}

describe("benchmark: from nothing to a linked issue and spec", () => {
  it("create path: description + 6 comments + spec doc in 2 commands, no ProseMirror by hand", async () => {
    const env = makeEnv();
    const { rumik, commands } = counted(env);
    writeFileSync(join(env.cwd, "description.md"), DESCRIPTION);
    writeFileSync(join(env.cwd, "comments.json"), JSON.stringify(COMMENTS));
    expect(pmFree(DESCRIPTION) && pmFree(JSON.stringify(COMMENTS))).toBe(true);

    // 1. The issue, its description and its six comments.
    const created = await rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "Search is slow",
      "--body-file",
      "description.md",
      "--comments-file",
      "comments.json",
      "--json",
    ]);
    expect(created.code).toBe(0);
    const issueKey: string = created.json.key;
    expect(issueKey).toMatch(/^CORE-\d+$/);
    expect(created.json.comments).toHaveLength(6);

    // 2. The spec document, linked as the issue's spec doc; its body backlinks to the issue.
    const spec = specFor(issueKey);
    writeFileSync(join(env.cwd, "spec.md"), spec);
    expect(pmFree(spec)).toBe(true);
    const doc = await rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "Search index spec",
      "--file",
      "spec.md",
      "--spec-for",
      issueKey,
      "--json",
    ]);
    expect(doc.code).toBe(0);
    expect(doc.json).toMatchObject({ specFor: issueKey, specLinked: true, draft: false });

    // The budget.
    expect(commands.length).toBe(2);
    expect(commands.length).toBeLessThanOrEqual(MAX_COMMANDS);

    // What the server received: Markdown converted by the CLI, never hand-made JSON.
    const [create] = env.server.callsTo("issues.create");
    expect(JSON.parse(create!.body.descriptionJson).type).toBe("doc");
    const posted = env.server.callsTo("comments.create").map((c) => c.body.body);
    expect(posted).toEqual(COMMENTS);

    // The read back shows the description, all six comments and both links.
    const shown = await env.rumik(["issues", "get", issueKey, "--comments"]);
    expect(shown.out).toContain("Search is slow");
    expect(shown.out).toContain("[!WARNING]");
    const comments = await env.rumik(["comments", "list", issueKey, "--json"]);
    expect(comments.json.comments).toHaveLength(6);
    expectLinkedBothWays(env, issueKey, doc.json.key, spec);
  });

  it("import path: a Linear issue with 6 comments + spec doc in 2 commands", async () => {
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: "lin_api_bench" },
    });
    const sixComments = {
      ...PARENT,
      parent: null,
      comments: {
        nodes: Array.from({ length: 6 }, (_, i) => ({
          id: `bc-${i + 1}`,
          body: `Imported comment ${i + 1}`,
          createdAt: `2026-01-1${i + 1}T09:00:00.000Z`,
          parent: null,
          user: { name: "Marta Ríos", email: "marta@example.com" },
        })),
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    };
    const linear = fakeLinear({ issues: [sixComments as unknown as typeof PARENT] });
    const { rumik, commands } = counted(env, { linearFetch: linear.fetch });

    // 1. One command copies the issue with its description and all six comments.
    const imported = await rumik(["import", "linear", "ENG-1", "--team", "CORE", "--json"]);
    expect(imported.code).toBe(0);
    expect(imported.json.issues[0]).toMatchObject({
      linear: "ENG-1",
      result: "created",
      comments: { total: 6, posted: 6, failed: 0 },
    });
    const issueKey: string = imported.json.issues[0].key;

    // 2. The spec document links both ways.
    const spec = specFor(issueKey);
    writeFileSync(join(env.cwd, "spec.md"), spec);
    const doc = await rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "Search index spec",
      "--file",
      "spec.md",
      "--spec-for",
      issueKey,
      "--json",
    ]);
    expect(doc.code).toBe(0);

    expect(commands.length).toBe(2);
    expect(commands.length).toBeLessThanOrEqual(MAX_COMMANDS);
    expect(env.server.callsTo("comments.create")).toHaveLength(6);
    expectLinkedBothWays(env, issueKey, doc.json.key, spec);
  });

  it("each broken dialect rule the skill names is refused locally with its line, before any write", async () => {
    const env = makeEnv();
    const cases: [string, string][] = [
      ["raw HTML", "# T\n\n<details>x</details>\n"],
      ["table alignment", "# T\n\n| a |\n| :---: |\n| 1 |\n"],
      ["bold around code", "# T\n\n**`code`**\n"],
      ["lower-case callout", "# T\n\n> [!note]\n> hi\n"],
    ];
    for (const [name, text] of cases) {
      writeFileSync(join(env.cwd, "bad.md"), text);
      const r = await env.rumik([
        "docs",
        "create",
        "--team",
        "CORE",
        "--title",
        "Bad",
        "--file",
        "bad.md",
      ]);
      expect(r.code, name).toBe(2);
      expect(r.err, name).toMatch(/line \d+/i);
    }
    expect(env.server.callsTo("docs.create")).toHaveLength(0);
  });
});
