import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// `POST /agent/v1/issues.activity`: the history of one issue for a key with the `read` scope.

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

async function call(t: TestConvex, key: string, body: unknown) {
  const response = await t.fetch("/agent/v1/issues.activity", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
  return { status: response.status, text, json: (parsed.data ?? {}) as Json, error: parsed.error };
}

/** Olivia (owner) writes the history; Bob (teams A and B) delegates to an agent. */
async function setup(opts: { scopes?: Scope[]; teamIds?: string[] } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    scopes: opts.scopes ?? ["read"],
    ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
  });
  const createIssue = async (teamId: string, title: string) => {
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title,
    });
    const row = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    return { issueId, key: `RMK-${row!.number}` };
  };
  const rename = (issueId: string, title: string) =>
    olivia.mutation(api.issues.updateIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      patch: { title },
    });
  return { t, s, w, olivia, agent, createIssue, rename };
}

describe("issues.activity", () => {
  it("is registered with a read scope, a summary and the three arguments", () => {
    const route = AGENT_ROUTES.find((entry) => entry.name === "issues.activity");
    expect(route).toMatchObject({
      kind: "read",
      scope: "read",
      handlerName: "agentApi:issuesActivity",
    });
    expect(route!.args.map((arg) => [arg.name, arg.required])).toEqual([
      ["key", true],
      ["sinceRev", false],
      ["limit", false],
    ]);
  });

  it("returns the history newest first, attributed, with the revision of each change", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "First title");
    await x.rename(issue.issueId, "Second title");
    await x.rename(issue.issueId, "Third title");

    const { status, json } = await call(x.t, x.agent.key, { key: issue.key });
    expect(status).toBe(200);
    expect(json.truncated).toBe(false);
    const revs = json.activity.map((entry: Json) => entry.rev);
    expect(revs).toEqual([...revs].sort((a, b) => b - a));
    expect(json.activity.map((entry: Json) => entry.kind)).toEqual(["update", "update", "create"]);
    expect(json.activity[0]).toMatchObject({
      actor: { kind: "member", name: "Olivia" },
      patch: { title: "Third title" },
    });
    expect(json.activity[0].patch).toEqual({ title: "Third title" });
    // The same entries a member's own query returns.
    const member = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId: issue.issueId,
    });
    expect(json.activity).toEqual(JSON.parse(JSON.stringify(member)));
  });

  it("returns docRemoval without the server-only document id", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.olivia.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `team:${x.s.teamA}`,
      title: "Agent removed doc",
    });
    const issueId = newLogicalId();
    await x.olivia.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId,
      teamId: x.s.teamA,
      title: "Has a document",
      docIds: [docId],
    });
    const issue = await x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    await x.olivia.mutation(api.docs.archiveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
    });

    const { status, json } = await call(x.t, x.agent.key, { key: `RMK-${issue!.number}` });
    expect(status).toBe(200);
    const entry = (json.activity as Json[]).find((row) => row.docRemoval !== undefined)!;
    expect(entry.docRemoval).toEqual({
      title: "Agent removed doc",
      reason: "archived",
      teamName: "Team A",
    });
    expect(entry.docRemoval).not.toHaveProperty("docId");
  });

  it("keeps only operations after sinceRev", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "First title");
    await x.rename(issue.issueId, "Second title");
    await x.rename(issue.issueId, "Third title");
    const all = (await call(x.t, x.agent.key, { key: issue.key })).json.activity as Json[];
    const midRev = all[1]!.rev as number;

    const later = await call(x.t, x.agent.key, { key: issue.key, sinceRev: midRev });
    expect(later.json.activity.map((entry: Json) => entry.patch.title)).toEqual(["Third title"]);
    const none = await call(x.t, x.agent.key, { key: issue.key, sinceRev: all[0]!.rev });
    expect(none.json).toEqual({ activity: [], truncated: false });
    const everything = await call(x.t, x.agent.key, { key: issue.key, sinceRev: 0 });
    expect(everything.json.activity).toHaveLength(3);
  });

  it("caps the page at limit and says when more matched", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "First title");
    await x.rename(issue.issueId, "Second title");
    await x.rename(issue.issueId, "Third title");

    const page = await call(x.t, x.agent.key, { key: issue.key, limit: 2 });
    expect(page.json.activity).toHaveLength(2);
    expect(page.json.truncated).toBe(true);
    expect(page.json.activity[0].patch.title).toBe("Third title");
    const exact = await call(x.t, x.agent.key, { key: issue.key, limit: 3 });
    expect(exact.json.activity).toHaveLength(3);
    expect(exact.json.truncated).toBe(false);
  });

  it("rejects a limit outside 1 to 200 and a bad sinceRev with VALIDATION", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "First title");
    for (const body of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }]) {
      const response = await call(x.t, x.agent.key, { key: issue.key, ...body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.error).toMatchObject({
        code: "VALIDATION",
        data: { field: "limit", reason: "range" },
      });
    }
    for (const sinceRev of [-1, 2.5]) {
      const response = await call(x.t, x.agent.key, { key: issue.key, sinceRev });
      expect(response.status).toBe(400);
      expect(response.error).toMatchObject({ code: "VALIDATION", data: { field: "sinceRev" } });
    }
    expect((await call(x.t, x.agent.key, { key: issue.key, limit: 200 })).status).toBe(200);
    expect((await call(x.t, x.agent.key, { key: issue.key, limit: 1 })).status).toBe(200);
  });

  it("answers NOT_FOUND for an unknown key and for a team outside the key's cut", async () => {
    const x = await setup({ teamIds: [] });
    const issue = await x.createIssue(x.s.teamA, "In a team the key cannot read");
    const cut = await call(x.t, x.agent.key, { key: issue.key });
    const unknown = await call(x.t, x.agent.key, { key: "RMK-99999" });
    const malformed = await call(x.t, x.agent.key, { key: "nope" });
    for (const response of [cut, unknown, malformed]) {
      expect(response.status).toBe(404);
      expect(response.error).toMatchObject({ code: "NOT_FOUND" });
    }
    // The same answer, so a key cannot probe which issues exist in a team it cannot read.
    expect(cut.error).toEqual(unknown.error);
  });

  it("reads one team and refuses the other when the key is narrowed to it", async () => {
    const x = await setup();
    const narrowed = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: ["read"],
      teamIds: [x.s.teamA],
    });
    const inA = await x.createIssue(x.s.teamA, "In A");
    const inB = await x.createIssue(x.s.teamB, "In B");
    expect((await call(x.t, narrowed.key, { key: inA.key })).status).toBe(200);
    expect((await call(x.t, narrowed.key, { key: inB.key })).status).toBe(404);
    expect((await call(x.t, x.agent.key, { key: inB.key })).status).toBe(200);
  });

  it("needs the read scope", async () => {
    const x = await setup({ scopes: ["drafts:write", "publish", "lease"] });
    const issue = await x.createIssue(x.s.teamA, "Any title");
    const response = await call(x.t, x.agent.key, { key: issue.key });
    expect(response.status).toBe(403);
    expect(response.error).toMatchObject({ code: "FORBIDDEN", data: { reason: "scope" } });
  });

  it("rejects an argument it does not take, naming it", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Any title");
    const response = await call(x.t, x.agent.key, { key: issue.key, since: 3 });
    expect(response.status).toBe(400);
    expect(response.error).toMatchObject({ code: "VALIDATION", data: { field: "since" } });
  });
});
