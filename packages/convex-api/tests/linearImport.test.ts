import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import {
  formatImportedAt,
  importedCommentBody,
  type ImportItem,
} from "../convex/model/linearImport";
import { newTest, seedWorkspace } from "./helpers";

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function setup() {
  const t = newTest();
  const seed = await seedWorkspace(t);
  const base = { workspaceId: seed.workspaceId, actingMemberId: seed.olivia.memberId };
  const run = (items: ImportItem[]) =>
    t.mutation(internal.linearImport.importBatch, { ...base, items });
  return { t, seed, base, run };
}

const issueItem = (teamId: string, over: Partial<Extract<ImportItem, { kind: "issue" }>> = {}) =>
  ({
    kind: "issue",
    linearId: "lin-issue-1",
    teamId,
    title: "Fix the thing",
    priority: 2,
    labelLinearIds: [],
    contentJson: JSON.stringify(doc("Body")),
    ...over,
  }) satisfies ImportItem;

describe("describeTarget", () => {
  it("names the owner as the acting member and lists teams and members", async () => {
    const { t, seed } = await setup();
    const target = await t.query(internal.linearImport.describeTarget, { workspaceSlug: "rumik" });
    expect(target.workspaceId).toBe(seed.workspaceId);
    expect(target.actingMemberId).toBe(seed.olivia.memberId);
    expect(target.teams.map((team) => team.key).sort()).toEqual(["TMA", "TMB"]);
    expect(target.members.map((m) => m.email)).toContain("alice@example.com");
  });

  it("refuses a plain member as the importer and an unknown workspace", async () => {
    const { t } = await setup();
    await expect(
      t.query(internal.linearImport.describeTarget, {
        workspaceSlug: "rumik",
        actingEmail: "alice@example.com",
      }),
    ).rejects.toThrow();
    await expect(
      t.query(internal.linearImport.describeTarget, { workspaceSlug: "nope" }),
    ).rejects.toThrow();
  });
});

describe("importBatch", () => {
  it("imports statuses, labels, projects, issues and comments through the model", async () => {
    const { t, seed, run } = await setup();
    const teamScope = `team:${seed.teamA}`;
    const results = await run([
      {
        kind: "status",
        linearId: "st-1",
        teamId: seed.teamA,
        name: "Reviewing",
        category: "review",
      },
      { kind: "status", linearId: "st-2", teamId: seed.teamA, name: "done", category: "completed" },
      { kind: "label", linearId: "lb-1", scopeKey: teamScope, name: "Bug", color: "#ff0000" },
      {
        kind: "project",
        linearId: "pr-1",
        scopeKey: teamScope,
        name: "Launch",
        state: "started",
        leadEmail: "alice@example.com",
        startDate: "2026-01-01",
        targetDate: "2026-02-01",
      },
      issueItem(seed.teamA, {
        statusLinearId: "st-1",
        labelLinearIds: ["lb-1"],
        projectLinearId: "pr-1",
        assigneeEmail: "alice@example.com",
        dueDate: "2026-03-01",
        estimate: 3,
      }),
      {
        kind: "comment",
        linearId: "cm-1",
        issueLinearId: "lin-issue-1",
        body: "Looks fine",
        authorName: "Alice",
        authorEmail: "alice@example.com",
        createdAt: "2026-03-01T14:02:11.000Z",
      },
      {
        kind: "comment",
        linearId: "cm-2",
        issueLinearId: "lin-issue-1",
        parentLinearId: "cm-1",
        body: "Agreed",
        authorName: "Zed Outsider",
        authorEmail: "zed@elsewhere.test",
        createdAt: "2026-03-02T09:00:00.000Z",
      },
    ]);
    expect(results.map((r) => r.outcome)).toEqual([
      "created",
      "adopted", // "Done" already exists in the default statuses: matched by name, never duplicated
      "created",
      "created",
      "created",
      "created",
      "created",
    ]);

    const issueResult = results[4]!;
    if (issueResult.outcome === "failed") throw new Error(issueResult.error);
    expect(issueResult.key).toMatch(/^RMK-\d+$/);
    expect(issueResult.notes).toEqual([]);

    const state = await t.run(async (ctx) => {
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueResult.rumikId))
        .first();
      const ops = await ctx.db
        .query("operations")
        .withIndex("by_ws_root", (q) =>
          q.eq("workspaceId", seed.workspaceId).eq("rootId", issueResult.rumikId),
        )
        .collect();
      const comments = await ctx.db.query("comments").collect();
      const body = await ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", issueResult.rumikId))
        .first();
      return { issue, ops, comments, body };
    });
    expect(state.issue).toMatchObject({
      title: "Fix the thing",
      priority: 2,
      estimate: 3,
      dueDate: "2026-03-01",
      scopeKey: teamScope,
      assigneeMemberId: seed.alice.memberId,
    });
    expect(state.issue?.labelIds).toHaveLength(1);
    expect(state.issue?.projectId).toBeDefined();
    // The sync feed saw the issue and its body.
    expect(state.ops.map((op) => `${op.kind}:${op.entityKind}`).sort()).toEqual([
      "create:issue",
      "pointer:body",
      "pointer:comment",
      "pointer:comment",
    ]);
    expect(state.body?.contentJson).toContain("Body");

    const byAlice = state.comments.find((c) => c.body.includes("Looks fine"))!;
    expect(byAlice.author).toEqual({ kind: "member", id: seed.alice.memberId });
    expect(byAlice.body).toContain("Originally posted 2026-03-01 14:02 UTC");
    const byZed = state.comments.find((c) => c.body.includes("Agreed"))!;
    expect(byZed.author).toEqual({ kind: "member", id: seed.olivia.memberId });
    expect(byZed.body).toContain("Originally posted by Zed Outsider on 2026-03-02 09:00 UTC");
    expect(byZed.parentCommentId).toBe(byAlice.id);
  });

  it("is idempotent: a second run creates nothing", async () => {
    const { t, seed, run } = await setup();
    const items: ImportItem[] = [
      { kind: "label", linearId: "lb-1", scopeKey: "ws", name: "Bug", color: "#ff0000" },
      issueItem(seed.teamA, { labelLinearIds: ["lb-1"] }),
      {
        kind: "comment",
        linearId: "cm-1",
        issueLinearId: "lin-issue-1",
        body: "Hi",
        createdAt: "2026-03-01T14:02:11.000Z",
      },
    ];
    const first = await run(items);
    const second = await run(items);
    expect(first.map((r) => r.outcome)).toEqual(["created", "created", "created"]);
    expect(second.map((r) => r.outcome)).toEqual(["existing", "existing", "existing"]);
    expect(second.map((r) => (r.outcome === "failed" ? "" : r.rumikId))).toEqual(
      first.map((r) => (r.outcome === "failed" ? "" : r.rumikId)),
    );
    const counts = await t.run(async (ctx) => ({
      issues: (await ctx.db.query("issues").collect()).length,
      comments: (await ctx.db.query("comments").collect()).length,
      labels: (await ctx.db.query("labels").collect()).length,
    }));
    expect(counts).toEqual({ issues: 1, comments: 1, labels: 1 });

    const mapped = await t.query(internal.linearImport.mappedIds, {
      workspaceId: seed.workspaceId,
      kind: "issue",
      linearIds: ["lin-issue-1", "lin-other"],
    });
    expect(mapped).toEqual(["lin-issue-1"]);
  });

  it("reports a failing item and keeps importing the rest", async () => {
    const { t, seed, run } = await setup();
    const results = await run([
      issueItem(seed.teamA, { linearId: "bad", priority: 9 }),
      issueItem(seed.teamA, { linearId: "good", title: "Good" }),
    ]);
    expect(results[0]).toMatchObject({ outcome: "failed", linearId: "bad" });
    expect(results[1]).toMatchObject({ outcome: "created", linearId: "good" });
    const issues = await t.run((ctx) => ctx.db.query("issues").collect());
    expect(issues.map((i) => i.title)).toEqual(["Good"]);
    // The failed item left no mapping, so a corrected re-run can still import it.
    const mapped = await t.query(internal.linearImport.mappedIds, {
      workspaceId: seed.workspaceId,
      kind: "issue",
      linearIds: ["bad", "good"],
    });
    expect(mapped).toEqual(["good"]);
  });

  it("leaves gaps empty and says so instead of inventing values", async () => {
    const { seed, run } = await setup();
    const [result] = await run([
      issueItem(seed.teamA, {
        statusLinearId: "unmapped-state",
        labelLinearIds: ["unknown-label"],
        projectLinearId: "unknown-project",
        parentLinearId: "unknown-parent",
        assigneeEmail: "nobody@elsewhere.test",
      }),
    ]);
    if (result === undefined || result.outcome === "failed") throw new Error("expected created");
    expect(result.notes).toHaveLength(5);
  });

  it("does not let a team member outside the issue's team post as themselves", async () => {
    const { t, seed, run } = await setup();
    // Alice is only in team A: an issue in team B is not hers to comment on.
    await run([
      issueItem(seed.teamB, { linearId: "b-issue" }),
      {
        kind: "comment",
        linearId: "cm-b",
        issueLinearId: "b-issue",
        body: "From Alice",
        authorName: "Alice",
        authorEmail: "alice@example.com",
        createdAt: "2026-03-01T14:02:11.000Z",
      },
    ]);
    const [comment] = await t.run((ctx) => ctx.db.query("comments").collect());
    expect(comment?.author).toEqual({ kind: "member", id: seed.olivia.memberId });
    expect(comment?.body).toContain("by Alice");
  });
});

describe("importBatch: assignees and acting member", () => {
  it("leaves the assignee empty for a plain member outside the issue's team", async () => {
    const { t, seed, run } = await setup();
    // Alice is only in team A; the issue goes to team B.
    const [result] = await run([
      issueItem(seed.teamB, { linearId: "b-issue", assigneeEmail: "alice@example.com" }),
    ]);
    expect(result).toMatchObject({ outcome: "created" });
    expect(result && "notes" in result ? result.notes.join("\n") : "").toContain(
      "alice@example.com",
    );
    const [issue] = await t.run((ctx) => ctx.db.query("issues").collect());
    expect(issue?.assigneeMemberId).toBeUndefined();
  });

  it("assigns a plain member who is in the issue's team", async () => {
    const { t, seed, run } = await setup();
    await run([issueItem(seed.teamA, { assigneeEmail: "alice@example.com" })]);
    const [issue] = await t.run((ctx) => ctx.db.query("issues").collect());
    expect(issue?.assigneeMemberId).toBe(seed.alice.memberId);
  });

  it("reports the teams the acting member can write in", async () => {
    const { t, seed } = await setup();
    const owner = await t.query(internal.linearImport.describeTarget, { workspaceSlug: "rumik" });
    expect([...owner.actingTeamIds].sort()).toEqual([seed.teamA, seed.teamB].sort());
    // An admin outside both teams reads every team but writes in none.
    const carol = await t.query(internal.linearImport.describeTarget, {
      workspaceSlug: "rumik",
      actingEmail: "carol@example.com",
    });
    expect(carol.actingTeamIds).toEqual([]);
  });

  it("fails a team item cleanly when the acting admin is not in the team", async () => {
    const { seed, t } = await setup();
    const [result] = await t.mutation(internal.linearImport.importBatch, {
      workspaceId: seed.workspaceId,
      actingMemberId: seed.carol.memberId,
      items: [issueItem(seed.teamA)],
    });
    expect(result).toMatchObject({ outcome: "failed" });
  });

  it("refuses to act as a plain member", async () => {
    const { seed, t } = await setup();
    const [result] = await t.mutation(internal.linearImport.importBatch, {
      workspaceId: seed.workspaceId,
      actingMemberId: seed.alice.memberId,
      items: [issueItem(seed.teamA)],
    });
    expect(result).toMatchObject({ outcome: "failed" });
    expect(result && "error" in result ? result.error : "").toContain("owner or admin");
  });
});

describe("importedCommentBody", () => {
  it("formats the timestamp in UTC", () => {
    expect(formatImportedAt("2026-03-01T14:02:11.000Z")).toBe("2026-03-01 14:02 UTC");
    expect(formatImportedAt("garbage")).toBe("garbage");
  });

  it("names a missing author and truncates an oversized comment", () => {
    const named = importedCommentBody({
      body: "x",
      createdAt: "2026-03-01T14:02:11.000Z",
      byMember: false,
    });
    expect(named.body).toContain("an unknown Linear user");
    const big = importedCommentBody({
      body: "y".repeat(30_000),
      createdAt: "2026-03-01T14:02:11.000Z",
      byMember: true,
    });
    expect(big.truncated).toBe(true);
    expect(big.body.length).toBeLessThanOrEqual(20_000);
  });
});
