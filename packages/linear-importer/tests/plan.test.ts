import { describe, expect, it } from "vitest";
import { bodyMarkdown, footerFor, toDocument } from "../src/convert";
import { createLinearClient, fetchLinearData, type LinearData } from "../src/linear";
import { buildPlan, countByKind, type ImportItem } from "../src/plan";
import { fakeLinear } from "./fixtures/linear";
import { TARGET } from "./fixtures/target";

async function linearData(includeClosed: boolean): Promise<LinearData> {
  const client = createLinearClient({
    apiKey: "k",
    fetch: fakeLinear().fetch,
    sleep: async () => undefined,
  });
  return fetchLinearData(client, { teamKeys: ["ENG", "OPS"], includeClosed });
}

const plan = async (options: { includeClosed?: boolean; teamMap?: Record<string, string> } = {}) =>
  buildPlan({
    linear: await linearData(options.includeClosed ?? false),
    target: TARGET,
    teamMap: options.teamMap ?? { ENG: "RMK" },
    includeClosed: options.includeClosed ?? false,
  });

const ofKind = <K extends ImportItem["kind"]>(items: ImportItem[], kind: K) =>
  items.filter((i): i is Extract<ImportItem, { kind: K }> => i.kind === kind);

describe("buildPlan", () => {
  it("maps statuses by Linear state type and reports the one with no category", async () => {
    const { items, gaps } = await plan();
    const statuses = ofKind(items, "status");
    expect(statuses.map((s) => [s.name, s.category])).toEqual([
      ["Backlog", "backlog"],
      ["In Progress", "started"],
      ["Done", "completed"],
    ]);
    expect(statuses.every((s) => s.teamId === "team-rmk")).toBe(true);
    expect(gaps).toContainEqual(
      expect.objectContaining({
        level: "warning",
        message: expect.stringContaining('state "Triage"'),
      }),
    );
  });

  it("imports workspace labels to the workspace and team labels to the mapped team", async () => {
    const { items, gaps, skipped } = await plan();
    const labels = ofKind(items, "label");
    expect(labels.find((l) => l.name === "Bug")?.scopeKey).toBe("ws");
    expect(labels.find((l) => l.name === "API")?.scopeKey).toBe("team:team-rmk");
    expect(labels.find((l) => l.name === "Odd")?.color).toBe("#808080");
    expect(labels.map((l) => l.name)).not.toContain("Area");
    expect(labels.map((l) => l.name)).not.toContain("Ops only");
    expect(gaps.some((g) => g.message.includes('Label "Odd"'))).toBe(true);
    expect(skipped.map((s) => s.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("label groups"),
        expect.stringContaining("not mapped"),
      ]),
    );
  });

  it("scopes a project by how many mapped teams it touches and drops an unknown lead", async () => {
    const { items, gaps } = await plan({ teamMap: { ENG: "RMK", OPS: "RMK" } });
    const projects = ofKind(items, "project");
    expect(projects.find((p) => p.name === "Launch")).toMatchObject({
      scopeKey: "team:team-rmk",
      state: "started",
      leadEmail: "owner@example.com",
      startDate: "2026-01-05",
      targetDate: "2026-03-01",
    });
    const shared = projects.find((p) => p.name === "Cross-team")!;
    expect(shared.scopeKey).toBe("ws");
    expect(shared.state).toBe("planned");
    expect(shared.leadEmail).toBeUndefined();
    expect(gaps.some((g) => g.message.includes("stranger@elsewhere.test"))).toBe(true);
  });

  it("leaves out projects with no mapped team", async () => {
    const { items, skipped } = await plan();
    expect(ofKind(items, "project").map((p) => p.name)).toEqual(["Launch", "Cross-team"]);
    expect(skipped).toContainEqual({ reason: "projects with no mapped team", count: 1 });
  });

  it("imports open issues oldest first with the parent before its child", async () => {
    const { items } = await plan();
    const issues = ofKind(items, "issue");
    expect(issues.map((i) => i.linearId)).toEqual(["i-parent", "i-child"]);
    expect(issues[1]!.parentLinearId).toBe("i-parent");
  });

  it("converts the description and keeps the Linear identifier and URL in the body footer", async () => {
    const { items } = await plan();
    const parent = ofKind(items, "issue")[0]!;
    const text = parent.contentJson;
    expect(text).toContain("Plan");
    expect(text).toContain("Imported from Linear: ");
    expect(text).toContain("https://linear.app/acme/issue/ENG-1/parent");
    expect(JSON.parse(parent.contentJson).type).toBe("doc");
  });

  it("maps priority, estimate, dates, labels, project, status and assignee", async () => {
    const { items } = await plan();
    const parent = ofKind(items, "issue")[0]!;
    expect(parent).toMatchObject({
      teamId: "team-rmk",
      priority: 2,
      estimate: 3,
      dueDate: "2026-03-10",
      startDate: "2026-02-01",
      statusLinearId: "s-progress",
      projectLinearId: "p-launch",
      assigneeEmail: "owner@example.com",
      labelLinearIds: ["l-bug", "l-api"],
    });
  });

  it("reports every value it cannot map instead of inventing one", async () => {
    const { items, gaps } = await plan();
    const child = ofKind(items, "issue")[1]!;
    expect(child.statusLinearId).toBeUndefined();
    expect(child.assigneeEmail).toBeUndefined();
    expect(child.estimate).toBeUndefined();
    expect(child.startDate).toBeUndefined();
    const messages = gaps.map((g) => g.message).join("\n");
    expect(messages).toContain("nobody@elsewhere.test");
    expect(messages).toContain("not a whole number");
    expect(messages).toContain("started after its due date");
    expect(messages).toContain('"Triage"');
    expect(gaps.every((g) => g.level === "warning")).toBe(true);
  });

  it("includes closed issues only on request", async () => {
    const open = await plan({ includeClosed: false });
    const all = await plan({ includeClosed: true });
    expect(ofKind(open.items, "issue")).toHaveLength(2);
    expect(ofKind(all.items, "issue").map((i) => i.linearId)).toContain("i-closed");
  });

  it("keeps closed issues out of the plan when the bundle was fetched open-only", async () => {
    const linear = await linearData(true);
    const { items, skipped } = buildPlan({
      linear,
      target: TARGET,
      teamMap: { ENG: "RMK" },
      includeClosed: false,
    });
    expect(ofKind(items, "issue").map((i) => i.linearId)).not.toContain("i-closed");
    expect(skipped).toContainEqual({ reason: "closed issues (pass --include-closed)", count: 1 });
  });

  it("imports comments in order and skips the empty one", async () => {
    const { items, skipped } = await plan();
    const comments = ofKind(items, "comment");
    expect(comments.map((c) => c.linearId)).toEqual(["c-1", "c-2", "c-4"]);
    expect(comments[1]!.parentLinearId).toBe("c-1");
    expect(comments[2]).toMatchObject({ authorName: "Zed", issueLinearId: "i-parent" });
    expect(comments[2]!.authorEmail).toBeUndefined();
    expect(skipped).toContainEqual({ reason: "empty comments", count: 1 });
  });

  it("is an error to give no mapping, or a team that does not exist on either side", async () => {
    const none = await plan({ teamMap: {} });
    expect(none.gaps).toContainEqual(expect.objectContaining({ level: "error" }));
    const bad = await plan({ teamMap: { NOPE: "RMK", ENG: "MISSING" } });
    const errors = bad.gaps.filter((g) => g.level === "error").map((g) => g.message);
    expect(errors).toEqual([
      "Linear has no team with key NOPE",
      "The Rumik workspace has no team with key MISSING; create it first",
    ]);
  });

  it("converts a description that opens with a thematic break without losing it", async () => {
    const linear = await linearData(false);
    linear.issues[0]!.description = "---\n\nImportant spec\n\n---\n\nmore";
    const { items } = buildPlan({
      linear,
      target: TARGET,
      teamMap: { ENG: "RMK" },
      includeClosed: false,
    });
    const issue = ofKind(items, "issue").find((i) => i.linearId === linear.issues[0]!.id)!;
    expect(issue.contentJson).toContain("Important spec");
    expect(issue.contentJson).toContain("more");
  });

  it("sends the document as JSON text, not a nested value", async () => {
    const { items } = await plan();
    const issue = ofKind(items, "issue")[0]!;
    expect(typeof issue.contentJson).toBe("string");
    expect(JSON.parse(issue.contentJson)).toMatchObject({ type: "doc" });
  });

  it("warns when an issue's label or project is not imported", async () => {
    const linear = await linearData(false);
    linear.issues[0]!.labelIds.push("l-group", "l-ops");
    linear.issues[0]!.projectId = "p-ops";
    const { gaps } = buildPlan({
      linear,
      target: TARGET,
      teamMap: { ENG: "RMK" },
      includeClosed: false,
    });
    const messages = gaps.map((g) => g.message).join("\n");
    expect(messages).toContain("label that is not imported");
    expect(messages).toContain("project that is not imported");
  });

  it("is an error when the importing member is not in the mapped Rumik team", async () => {
    const linear = await linearData(false);
    const { gaps } = buildPlan({
      linear,
      target: { ...TARGET, actingTeamIds: [] },
      teamMap: { ENG: "RMK" },
      includeClosed: false,
    });
    expect(gaps).toContainEqual(
      expect.objectContaining({
        level: "error",
        message: expect.stringContaining("not in the Rumik team RMK"),
      }),
    );
  });

  it("counts the plan by kind", async () => {
    const { items } = await plan();
    expect(countByKind(items)).toEqual({ status: 3, label: 3, project: 2, issue: 2, comment: 3 });
  });

  it("builds the same plan twice (a dry run and the real run agree)", async () => {
    expect(await plan()).toEqual(await plan());
  });

  it("lists what it repaired in a description, by issue and line", async () => {
    const linear = await linearData(false);
    linear.issues[0]!.description = "Intro.\n\nShip it from <date>.";
    const { repairs } = buildPlan({
      linear,
      target: TARGET,
      teamMap: { ENG: "RMK" },
      includeClosed: false,
    });
    expect(repairs).toEqual([
      {
        issue: linear.issues[0]!.identifier,
        line: 3,
        construct: "html",
        action: "escaped as text",
      },
    ]);
  });
});

describe("convert", () => {
  it("puts the footer after the description, or alone when there is none", () => {
    const issue = { identifier: "ENG-9", url: "https://linear.app/x/ENG-9" };
    expect(footerFor(issue)).toBe(
      "---\n\nImported from Linear: [ENG-9](https://linear.app/x/ENG-9)",
    );
    expect(bodyMarkdown({ ...issue, description: "  Hello  " })).toBe(
      `Hello\n\n${footerFor(issue)}`,
    );
    expect(bodyMarkdown({ ...issue, description: null })).toBe(footerFor(issue));
  });

  it("converts Markdown to a ProseMirror document", () => {
    const { content, repairs } = toDocument("# Title\n\n- a\n- b");
    expect(repairs).toEqual([]);
    expect(content.type).toBe("doc");
    expect(JSON.stringify(content)).toContain("Title");
  });
});
