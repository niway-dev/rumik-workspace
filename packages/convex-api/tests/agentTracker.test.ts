import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

async function call(
  t: TestConvex,
  name: string,
  key: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, json: (text === "" ? {} : JSON.parse(text)) as Json };
}

const ALL_SCOPES: Scope[] = ["read", "drafts:write", "publish", "lease"];
const TOKEN = "lease-token-".padEnd(43, "x");

/** Olivia (owner), Bob (teams A and B) with a publishing agent; Alice (team A) owns no agent yet. */
async function setup(opts: { scopes?: Scope[]; teamIds?: string[] } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    scopes: opts.scopes ?? ALL_SCOPES,
    ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
  });
  const statusesOf = (teamId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("statuses")
        .withIndex("by_ws_team", (q) => q.eq("workspaceId", s.workspaceId).eq("teamId", teamId))
        .collect(),
    );
  const statusIn = async (teamId: string, category: string) =>
    (await statusesOf(teamId)).find((row) => row.category === category)!.id;
  const createIssue = async (
    teamId: string,
    title: string,
    extra: Record<string, unknown> = {},
  ) => {
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title,
      ...extra,
    });
    const row = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    return { issueId, key: `RMK-${row!.number}` };
  };
  const labelIn = async (scopeKey: string, name: string) =>
    (
      await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
        color: "#112233",
      })
    ).labelId;
  const projectIn = async (scopeKey: string, name: string) =>
    (
      await olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
      })
    ).projectId;
  const issueRow = (issueId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  const operationsOf = (operationId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("operations")
        .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
        .collect(),
    );
  const allOperations = () => t.run((ctx) => ctx.db.query("operations").collect());
  return {
    t,
    s,
    w,
    olivia,
    agent,
    statusesOf,
    statusIn,
    createIssue,
    labelIn,
    projectIn,
    issueRow,
    operationsOf,
    allOperations,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("AC21: comments.list and comments.create", () => {
  it("lists the comments of a readable issue, oldest first, with the agent as author", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Talk about it");
    await x.olivia.mutation(api.comments.addComment, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issue.issueId,
      body: "From a human",
    });
    const created = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: "From the agent",
    });
    expect(created.status).toBe(200);
    expect(created.json.data.commentId).toEqual(expect.any(String));

    const { status, json } = await call(x.t, "comments.list", x.agent.key, { key: issue.key });
    expect(status).toBe(200);
    expect(json.data.comments.map((comment: Json) => comment.body)).toEqual([
      "From a human",
      "From the agent",
    ]);
    expect(json.data.comments[1]).toMatchObject({
      id: created.json.data.commentId,
      rootId: issue.issueId,
      author: { kind: "agent", id: x.agent.agentId },
    });
    expect(json.data.comments[0]).not.toHaveProperty("_id");
  });

  it("answers an issue of a team outside the key's cut, and an unknown key, with 404", async () => {
    const x = await setup({ teamIds: [] });
    const inA = await x.createIssue(x.s.teamA, "Hidden");
    for (const key of [inA.key, "RMK-9999", "nonsense"]) {
      const list = await call(x.t, "comments.list", x.agent.key, { key });
      expect(list.status, `list ${key}`).toBe(404);
      const create = await call(x.t, "comments.create", x.agent.key, {
        key,
        operationId: newLogicalId(),
        body: "nope",
      });
      expect(create.status, `create ${key}`).toBe(404);
      expect(create.json.error.code).toBe("NOT_FOUND");
    }
  });

  it("lists with the read scope alone and refuses comments.create without publish with 403", async () => {
    const x = await setup({ scopes: ["read", "drafts:write", "lease"] });
    const issue = await x.createIssue(x.s.teamA, "Read only");
    expect((await call(x.t, "comments.list", x.agent.key, { key: issue.key })).status).toBe(200);
    const created = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: "no publish",
    });
    expect(created.status).toBe(403);
    expect(created.json.error.data).toMatchObject({ reason: "scope" });
    const none = await call(x.t, "comments.list", x.agent.key, { key: issue.key });
    expect(none.json.data.comments).toEqual([]);
  });

  it("attributes the operation to the agent on behalf of the delegator, with the request's source", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Attributed");
    const first = newLogicalId();
    const second = newLogicalId();
    await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: first,
      body: "default source",
    });
    await call(
      x.t,
      "comments.create",
      x.agent.key,
      { key: issue.key, operationId: second, body: "mcp source" },
      { "rumik-client": "mcp" },
    );
    const [one] = await x.operationsOf(first);
    const [two] = await x.operationsOf(second);
    for (const op of [one!, two!]) {
      expect(op.actor).toEqual({ kind: "agent", id: x.agent.agentId });
      expect(op.onBehalfOf).toEqual({ kind: "member", id: x.s.bob.memberId });
    }
    expect(one!.source).toBe("cli");
    expect(two!.source).toBe("mcp");
  });

  it("replies to a comment and refuses a parent from another issue or an empty body with 400", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Thread");
    const other = await x.createIssue(x.s.teamA, "Elsewhere");
    const parent = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: "Parent",
    });
    const reply = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: "Reply",
      parentCommentId: parent.json.data.commentId,
    });
    expect(reply.status).toBe(200);
    const listed = await call(x.t, "comments.list", x.agent.key, { key: issue.key });
    expect(listed.json.data.comments[1].parentCommentId).toBe(parent.json.data.commentId);

    const wrongIssue = await call(x.t, "comments.create", x.agent.key, {
      key: other.key,
      operationId: newLogicalId(),
      body: "Wrong parent",
      parentCommentId: parent.json.data.commentId,
    });
    expect(wrongIssue.status).toBe(400);
    const empty = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: "   ",
    });
    expect(empty.status).toBe(400);
    expect(empty.json.error.code).toBe("VALIDATION");
    const badId = await call(x.t, "comments.create", x.agent.key, {
      key: issue.key,
      operationId: "not-a-uuid",
      body: "x",
    });
    expect(badId.status).toBe(400);
  });

  it("replays a retry with the same operationId: same result, one comment, one operation", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Retry");
    const body = { key: issue.key, operationId: newLogicalId(), body: "Once" };
    const first = await call(x.t, "comments.create", x.agent.key, body);
    const second = await call(x.t, "comments.create", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await x.operationsOf(body.operationId)).toHaveLength(1);
    const listed = await call(x.t, "comments.list", x.agent.key, { key: issue.key });
    expect(listed.json.data.comments).toHaveLength(1);
  });

  it("refuses another agent's operationId with 409, and a replay once the delegator lost the team with 404", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Replay guard");
    const alice = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ALL_SCOPES,
    });
    const body = { key: issue.key, operationId: newLogicalId(), body: "Bob's agent" };
    expect((await call(x.t, "comments.create", x.agent.key, body)).status).toBe(200);
    const stolen = await call(x.t, "comments.create", alice.key, { ...body, body: "Alice's" });
    expect(stolen.status).toBe(409);
    expect(stolen.json.error.code).toBe("CONFLICT");

    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamA,
      memberId: x.s.bob.memberId,
    });
    const replay = await call(x.t, "comments.create", x.agent.key, body);
    expect(replay.status).toBe(404);
    expect(replay.text).not.toContain("commentId");
  });
});

describe("AC22: issues.update patch", () => {
  it("patches every allowed field through updateIssue, attributed to the agent", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Before");
    const done = await x.statusIn(x.s.teamA, "completed");
    const label = await x.labelIn("ws", "Bug");
    const project = await x.projectIn(`team:${x.s.teamA}`, "Launch");
    const operationId = newLogicalId();
    const { status, json } = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId,
      patch: {
        title: "After",
        statusId: done,
        priority: 2,
        labelIds: [label],
        projectId: project,
        assigneeMemberId: x.s.alice.memberId,
        startDate: "2026-01-05",
        dueDate: "2026-02-01",
      },
    });
    expect(status).toBe(200);
    expect(json.data).toMatchObject({ rev: 2 });
    const row = await x.issueRow(issue.issueId);
    expect(row).toMatchObject({
      title: "After",
      statusId: done,
      priority: 2,
      labelIds: [label],
      projectId: project,
      assigneeMemberId: x.s.alice.memberId,
      startDate: "2026-01-05",
      dueDate: "2026-02-01",
    });
    expect(row!.completedAt).toBeDefined();
    const [op] = await x.operationsOf(operationId);
    expect(op).toMatchObject({
      kind: "update",
      actor: { kind: "agent", id: x.agent.agentId },
      onBehalfOf: { kind: "member", id: x.s.bob.memberId },
      source: "cli",
    });
  });

  it("clears the assignee, project and dates with null", async () => {
    const x = await setup();
    const project = await x.projectIn("ws", "Everywhere");
    const issue = await x.createIssue(x.s.teamA, "Clear me", {
      assigneeMemberId: x.s.alice.memberId,
      projectId: project,
      startDate: "2026-01-05",
      dueDate: "2026-02-01",
    });
    const { status } = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { assigneeMemberId: null, projectId: null, startDate: null, dueDate: null },
    });
    expect(status).toBe(200);
    const row = await x.issueRow(issue.issueId);
    expect(row!.assigneeMemberId).toBeUndefined();
    expect(row!.projectId).toBeUndefined();
    expect(row!.startDate).toBeUndefined();
    expect(row!.dueDate).toBeUndefined();
  });

  it("refuses a status, label or project outside the issue's team, or an unknown assignee, with 400 and changes nothing", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Stay put");
    const foreignStatus = await x.statusIn(x.s.teamB, "completed");
    const foreignLabel = await x.labelIn(`team:${x.s.teamB}`, "B only");
    const foreignProject = await x.projectIn(`team:${x.s.teamB}`, "B project");
    const before = await x.issueRow(issue.issueId);
    const opsBefore = (await x.allOperations()).length;
    const patches = [
      { statusId: foreignStatus },
      { labelIds: [foreignLabel] },
      { projectId: foreignProject },
      { assigneeMemberId: newLogicalId() },
      { statusId: newLogicalId() },
    ];
    for (const patch of patches) {
      const { status, json } = await call(x.t, "issues.update", x.agent.key, {
        key: issue.key,
        operationId: newLogicalId(),
        patch,
      });
      expect(status, JSON.stringify(patch)).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
    expect(await x.issueRow(issue.issueId)).toEqual(before);
    expect((await x.allOperations()).length).toBe(opsBefore);
  });

  it("refuses a call with neither patch nor body, an empty patch and a field the route does not take", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Strict");
    for (const extra of [{}, { patch: {} }, { patch: { sortKey: "a0" } }, { patch: { rev: 9 } }]) {
      const { status, json } = await call(x.t, "issues.update", x.agent.key, {
        key: issue.key,
        operationId: newLogicalId(),
        ...extra,
      });
      expect(status, JSON.stringify(extra)).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
  });

  it("replays a retry with the same operationId: same result, one operation, one rev", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Retry");
    const body = { key: issue.key, operationId: newLogicalId(), patch: { title: "Once" } };
    const first = await call(x.t, "issues.update", x.agent.key, body);
    const second = await call(x.t, "issues.update", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await x.operationsOf(body.operationId)).toHaveLength(1);
    expect((await x.issueRow(issue.issueId))!.rev).toBe(2);
  });

  it("refuses without publish (403), outside the cut (404), and another agent's operationId (409)", async () => {
    const x = await setup({ scopes: ["read", "drafts:write", "lease"] });
    const issue = await x.createIssue(x.s.teamA, "Guarded");
    const refused = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { title: "No" },
    });
    expect(refused.status).toBe(403);
    expect(refused.json.error.data).toMatchObject({ reason: "scope" });

    const narrow = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: ALL_SCOPES,
      teamIds: [x.s.teamB],
    });
    const outside = await call(x.t, "issues.update", narrow.key, {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { title: "No" },
    });
    expect(outside.status).toBe(404);

    const bob = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: ALL_SCOPES,
    });
    const alice = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ALL_SCOPES,
    });
    const operationId = newLogicalId();
    expect(
      (
        await call(x.t, "issues.update", bob.key, {
          key: issue.key,
          operationId,
          patch: { title: "Bob's" },
        })
      ).status,
    ).toBe(200);
    const stolen = await call(x.t, "issues.update", alice.key, {
      key: issue.key,
      operationId,
      patch: { title: "Bob's" },
    });
    expect(stolen.status).toBe(409);
    expect((await x.issueRow(issue.issueId))!.title).toBe("Bob's");
  });
});

describe("AC23: the description through issues.update", () => {
  const getDescription = async (x: Setup, key: string) =>
    (await call(x.t, "issues.get", x.agent.key, { key })).json.data.description;

  it("saves the description with the current baseRev and bumps bodyRev", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Describe me");
    const first = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("v1") },
    });
    expect(first.status).toBe(200);
    expect(await getDescription(x, issue.key)).toEqual({ doc: doc("v1"), bodyRev: 1 });
    const second = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseRev: 1, content: doc("v2") },
    });
    expect(second.status).toBe(200);
    expect(await getDescription(x, issue.key)).toEqual({ doc: doc("v2"), bodyRev: 2 });
  });

  it("applies the patch and the description together, attributed to the agent", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Both");
    const operationId = newLogicalId();
    const bodyOperationId = newLogicalId();
    const { status } = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId,
      patch: { title: "Both, done" },
      body: { operationId: bodyOperationId, baseRev: 0, content: doc("Details") },
    });
    expect(status).toBe(200);
    expect((await x.issueRow(issue.issueId))!.title).toBe("Both, done");
    expect(await getDescription(x, issue.key)).toEqual({ doc: doc("Details"), bodyRev: 1 });
    const [body] = await x.operationsOf(bodyOperationId);
    expect(body).toMatchObject({
      kind: "pointer",
      actor: { kind: "agent", id: x.agent.agentId },
      onBehalfOf: { kind: "member", id: x.s.bob.memberId },
    });
  });

  it("answers a stale baseRev with 409 CONFLICT and currentRev, and writes nothing", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Raced");
    await x.olivia.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issue.issueId,
      baseRev: 0,
      content: doc("Human wrote this"),
    });
    const before = await x.issueRow(issue.issueId);
    const opsBefore = (await x.allOperations()).length;
    const operationId = newLogicalId();
    const { status, json } = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId,
      patch: { title: "Must not land", priority: 1 },
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("Agent overwrite") },
    });
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "CONFLICT", data: { currentRev: 1 } });
    expect(await x.issueRow(issue.issueId)).toEqual(before);
    expect(await getDescription(x, issue.key)).toEqual({
      doc: doc("Human wrote this"),
      bodyRev: 1,
    });
    expect((await x.allOperations()).length).toBe(opsBefore);
    expect(await x.operationsOf(operationId)).toEqual([]);
  });

  it("replays a retry of a call that carried a description", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Replayed");
    const request = {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { priority: 3 },
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("Once") },
    };
    const first = await call(x.t, "issues.update", x.agent.key, request);
    const second = await call(x.t, "issues.update", x.agent.key, request);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await getDescription(x, issue.key)).toEqual({ doc: doc("Once"), bodyRev: 1 });
    expect(await x.operationsOf(request.operationId)).toHaveLength(1);
    expect(await x.operationsOf(request.body.operationId)).toHaveLength(1);
  });

  it("refuses content that is not a document, and one operationId used for both writes, with 400", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Bad body");
    const notDoc = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseRev: 0, content: "# Markdown" },
    });
    expect(notDoc.status).toBe(400);
    expect(notDoc.json.error.code).toBe("VALIDATION");
    const shared = newLogicalId();
    const same = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: shared,
      patch: { title: "x" },
      body: { operationId: shared, baseRev: 0, content: doc("x") },
    });
    expect(same.status).toBe(400);
    expect((await x.issueRow(issue.issueId))!.title).toBe("Bad body");
  });
});

describe("AC23: review follow-ups", () => {
  it("returns the new bodyRev so the next edit knows its baseRev", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Revs");
    const first = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("one") },
    });
    expect(first.json.data).toMatchObject({ rev: 1, bodyRev: 1 });
    const patchOnly = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { priority: 1 },
    });
    expect(patchOnly.json.data).not.toHaveProperty("bodyRev");
  });

  it("refuses a description on an archived issue with 409, like a patch", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Archived");
    await x.olivia.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: issue.issueId,
    });
    const opsBefore = (await x.allOperations()).length;
    const body = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("late") },
    });
    expect(body.status).toBe(409);
    const patch = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { title: "late" },
    });
    expect(patch.status).toBe(409);
    expect((await x.allOperations()).length).toBe(opsBefore);
  });

  it("accepts one operationId on a description-only call", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Same id");
    const id = newLogicalId();
    const { status } = await call(x.t, "issues.update", x.agent.key, {
      key: issue.key,
      operationId: id,
      body: { operationId: id, baseRev: 0, content: doc("ok") },
    });
    expect(status).toBe(200);
  });
});

describe("AC24: statuses.list, labels.list and projects.list", () => {
  it("returns the team's statuses, and the team's and ws rows of labels and projects", async () => {
    const x = await setup();
    const wsLabel = await x.labelIn("ws", "Everywhere");
    const aLabel = await x.labelIn(`team:${x.s.teamA}`, "Only A");
    await x.labelIn(`team:${x.s.teamB}`, "Only B");
    const wsProject = await x.projectIn("ws", "Company");
    const aProject = await x.projectIn(`team:${x.s.teamA}`, "A project");
    await x.projectIn(`team:${x.s.teamB}`, "B project");

    const statuses = await call(x.t, "statuses.list", x.agent.key, { teamKey: "TMA" });
    expect(statuses.status).toBe(200);
    const expected = (await x.statusesOf(x.s.teamA)).map((row) => row.id).sort();
    expect(statuses.json.data.statuses.map((row: Json) => row.id).sort()).toEqual(expected);
    expect(statuses.json.data.statuses[0]).not.toHaveProperty("_id");

    const labels = await call(x.t, "labels.list", x.agent.key, { teamKey: "TMA" });
    expect(labels.json.data.labels.map((row: Json) => row.id).sort()).toEqual(
      [wsLabel, aLabel].sort(),
    );
    const projects = await call(x.t, "projects.list", x.agent.key, { teamKey: "TMA" });
    expect(projects.json.data.projects.map((row: Json) => row.id).sort()).toEqual(
      [wsProject, aProject].sort(),
    );
    expect(projects.json.data.projects[0]).not.toHaveProperty("_id");
  });

  it("keeps team B's rows out of team A's lists even though the delegator reads both", async () => {
    const x = await setup();
    await x.labelIn(`team:${x.s.teamB}`, "Only B");
    const labels = await call(x.t, "labels.list", x.agent.key, { teamKey: "TMA" });
    expect(labels.json.data.labels).toEqual([]);
    const inB = await call(x.t, "labels.list", x.agent.key, { teamKey: "TMB" });
    expect(inB.json.data.labels.map((row: Json) => row.name)).toEqual(["Only B"]);
  });

  it("answers a team outside the key's cut, a team the delegator left and an unknown key with 404", async () => {
    const x = await setup({ teamIds: [] });
    const narrow = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: ALL_SCOPES,
      teamIds: [x.s.teamA],
    });
    for (const route of ["statuses.list", "labels.list", "projects.list"]) {
      const outside = await call(x.t, route, narrow.key, { teamKey: "TMB" });
      expect(outside.status, `${route} outside`).toBe(404);
      expect(outside.json.error.code).toBe("NOT_FOUND");
      const none = await call(x.t, route, x.agent.key, { teamKey: "TMA" });
      expect(none.status, `${route} empty cut`).toBe(404);
      const unknown = await call(x.t, route, narrow.key, { teamKey: "NOPE" });
      expect(unknown.status, `${route} unknown`).toBe(404);
      const ok = await call(x.t, route, narrow.key, { teamKey: "TMA" });
      expect(ok.status, `${route} inside`).toBe(200);
    }
  });

  it("answers an archived team with 404, as agent.whoami hides it", async () => {
    const x = await setup();
    await x.t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", x.s.workspaceId).eq("key", "TMB"))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: Date.now() });
    });
    for (const route of ["statuses.list", "labels.list", "projects.list", "issues.list"]) {
      const { status } = await call(x.t, route, x.agent.key, { teamKey: "TMB" });
      expect(status, route).toBe(404);
    }
  });

  it("needs the read scope", async () => {
    const x = await setup({ scopes: ["lease"] });
    for (const route of ["statuses.list", "labels.list", "projects.list"]) {
      const { status, json } = await call(x.t, route, x.agent.key, { teamKey: "TMA" });
      expect(status, route).toBe(403);
      expect(json.error.data).toMatchObject({ reason: "scope" });
    }
  });
});

describe("projects.create", () => {
  const create = (x: Awaited<ReturnType<typeof setup>>, body: Json, key = x.agent.key) =>
    call(x.t, "projects.create", key, { operationId: newLogicalId(), teamKey: "TMA", ...body });
  const projectsNamed = (x: Awaited<ReturnType<typeof setup>>, name: string) =>
    x.t.run(async (ctx) =>
      (await ctx.db.query("projects").collect()).filter((row) => row.name === name),
    );

  it("creates a planned project in the team, by the agent, that an issue can use at once", async () => {
    const x = await setup();
    const made = await create(x, { name: "  Trip Planner " });
    expect(made.status).toBe(200);
    expect(made.json.data).toEqual({
      projectId: expect.any(String),
      name: "Trip Planner",
      scopeKey: `team:${x.s.teamA}`,
      created: true,
    });
    const [row] = await projectsNamed(x, "Trip Planner");
    expect(row).toMatchObject({ state: "planned", createdBy: { kind: "agent" } });

    const issue = await call(x.t, "issues.create", x.agent.key, {
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamKey: "TMA",
      title: "Places first",
      projectId: made.json.data.projectId,
    });
    expect(issue.status).toBe(200);
  });

  it("replays the same operationId, and refuses one another actor used", async () => {
    const x = await setup();
    const operationId = newLogicalId();
    const first = await create(x, { name: "Once", operationId });
    const again = await create(x, { name: "Once", operationId });
    expect(again.json.data).toEqual(first.json.data);
    expect(await projectsNamed(x, "Once")).toHaveLength(1);

    const memberOperation = newLogicalId();
    await x.olivia.mutation(api.projects.createProject, {
      ...x.w,
      operationId: memberOperation,
      scopeKey: `team:${x.s.teamA}`,
      name: "By a member",
    });
    const stolen = await create(x, { name: "By a member", operationId: memberOperation });
    expect(stolen.status).toBe(409);

    const otherTeam = await create(x, { name: "Once", operationId, teamKey: "TMB" });
    expect(otherTeam.status).toBe(409);
  });

  it("refuses a name two projects of one scope already share, and lists their ids", async () => {
    const x = await setup();
    const ids = [
      await x.projectIn(`team:${x.s.teamA}`, "Twice"),
      await x.projectIn(`team:${x.s.teamA}`, "twice"),
    ];
    const made = await create(x, { name: "Twice" });
    expect(made.status).toBe(400);
    expect(made.json.error.data).toMatchObject({ field: "name", reason: "ambiguous_name" });
    for (const id of ids) expect(made.json.error.message).toContain(id);
  });

  it("prefers the team's project when the workspace has one of the same name", async () => {
    const x = await setup();
    await x.projectIn("ws", "Shared");
    const inTeam = await x.projectIn(`team:${x.s.teamA}`, "Shared");
    const made = await create(x, { name: "shared" });
    expect(made.json.data).toMatchObject({ projectId: inTeam, created: false });
  });

  it("returns the team's or the workspace's project of that name instead of a second one", async () => {
    const x = await setup();
    const inTeam = await x.projectIn(`team:${x.s.teamA}`, "Trip Planner");
    const inWorkspace = await x.projectIn("ws", "Company");
    const team = await create(x, { name: "trip planner" });
    expect(team.json.data).toEqual({
      projectId: inTeam,
      name: "Trip Planner",
      scopeKey: `team:${x.s.teamA}`,
      created: false,
    });
    const workspace = await create(x, { name: "COMPANY" });
    expect(workspace.json.data).toMatchObject({
      projectId: inWorkspace,
      scopeKey: "ws",
      created: false,
    });
  });

  it("ignores another team's project of that name", async () => {
    const x = await setup();
    const other = await x.projectIn(`team:${x.s.teamB}`, "Shared name");
    const made = await create(x, { name: "Shared name" });
    expect(made.json.data.created).toBe(true);
    expect(made.json.data.projectId).not.toBe(other);
  });

  it("needs publish, a team inside the key's cut and a name", async () => {
    const x = await setup({ teamIds: [] });
    expect((await create(x, { name: "No team" })).status).toBe(404);

    const y = await setup({ scopes: ["read", "drafts:write", "lease"] });
    const refused = await create(y, { name: "No scope" });
    expect(refused.status).toBe(403);
    expect(refused.json.error.data).toMatchObject({ reason: "scope" });

    const z = await setup();
    const blank = await create(z, { name: "   " });
    expect(blank.status).toBe(400);
    expect(blank.json.error.code).toBe("VALIDATION");
  });
});

describe("AC25: issues.list text filter", () => {
  const keysOf = (json: Json) => json.data.issues.map((issue: Json) => issue.key);

  it("matches the title case-insensitively and the exact issue key", async () => {
    const x = await setup();
    const login = await x.createIssue(x.s.teamA, "Fix LOGIN redirect");
    const other = await x.createIssue(x.s.teamA, "Unrelated");
    expect(
      keysOf((await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", text: "login" })).json),
    ).toEqual([login.key]);
    expect(
      keysOf(
        (await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", text: "REDIRECT" })).json,
      ),
    ).toEqual([login.key]);
    expect(
      keysOf(
        (
          await call(x.t, "issues.list", x.agent.key, {
            teamKey: "TMA",
            text: other.key.toLowerCase(),
          })
        ).json,
      ),
    ).toEqual([other.key]);
  });

  it("matches a key exactly, never as a prefix of a longer number", async () => {
    const x = await setup();
    const keys: string[] = [];
    for (let i = 0; i < 10; i++) keys.push((await x.createIssue(x.s.teamA, `Plain ${i}`)).key);
    const one = keys[0]!;
    const { json } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", text: one });
    expect(keysOf(json)).toEqual([one]);
  });

  it("combines with statusCategory and pages past rows the filter drops", async () => {
    const x = await setup();
    const started = await x.statusIn(x.s.teamA, "started");
    const backlog = await x.statusIn(x.s.teamA, "backlog");
    for (let i = 0; i < 4; i++) {
      await x.createIssue(x.s.teamA, `noise ${i}`, { statusId: backlog });
    }
    await x.createIssue(x.s.teamA, "needle in backlog", { statusId: backlog });
    const hit = await x.createIssue(x.s.teamA, "needle started", { statusId: started });
    const { json } = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      text: "needle",
      statusCategory: "started",
      limit: 1,
    });
    expect(keysOf(json)).toEqual([hit.key]);
    const both = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      text: "needle",
      limit: 1,
    });
    expect(both.json.data.issues).toHaveLength(1);
    expect(both.json.data.nextCursor).not.toBeNull();
    const next = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      text: "needle",
      limit: 1,
      cursor: both.json.data.nextCursor,
    });
    expect(next.json.data.issues).toHaveLength(1);
    expect(keysOf(next.json)).not.toEqual(keysOf(both.json));
  });

  it("matches a key under a previous workspace prefix, as issues.get resolves it", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Renamed prefix");
    await x.t.run(async (ctx) => {
      const row = await ctx.db.query("workspaces").first();
      await ctx.db.patch(row!._id, { previousPrefixes: ["OLD"] });
    });
    const old = `OLD-${issue.key.split("-")[1]}`;
    const { json } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", text: old });
    expect(keysOf(json)).toEqual([issue.key]);
  });

  it("refuses blank text and the not-yet-shipped filters argument with 400", async () => {
    const x = await setup();
    for (const extra of [
      { text: "   " },
      { text: "" },
      { filters: { v: 1, op: "and", args: [] } },
    ]) {
      const { status, json } = await call(x.t, "issues.list", x.agent.key, {
        teamKey: "TMA",
        ...extra,
      });
      expect(status, JSON.stringify(extra)).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
  });
});

describe("AC26: the new routes follow the 8a.1 rules", () => {
  it("counts comments.create and issues.update against the key's own write bucket", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup();
    const other = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ALL_SCOPES,
    });
    const body = (key: string) => ({ key, operationId: newLogicalId(), body: "x" });
    for (let i = 0; i < 30; i += 1) {
      const { status } = await call(x.t, "comments.create", x.agent.key, body("RMK-999"));
      expect(status, `comment ${i + 1}`).toBe(404);
    }
    for (let i = 0; i < 30; i += 1) {
      const { status } = await call(x.t, "issues.update", x.agent.key, {
        key: "RMK-999",
        operationId: newLogicalId(),
        patch: { title: "x" },
      });
      expect(status, `update ${i + 1}`).toBe(404);
    }
    const limited = await call(x.t, "comments.create", x.agent.key, body("RMK-999"));
    expect(limited.status).toBe(429);
    expect(limited.json.error.code).toBe("RATE_LIMITED");
    const limitedUpdate = await call(x.t, "issues.update", x.agent.key, {
      key: "RMK-999",
      operationId: newLogicalId(),
      patch: { title: "x" },
    });
    expect(limitedUpdate.status).toBe(429);
    expect((await call(x.t, "comments.create", other.key, body("RMK-999"))).status).toBe(404);
  });

  it("never debits a read", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Reads");
    for (let i = 0; i < 70; i += 1) {
      expect((await call(x.t, "comments.list", x.agent.key, { key: issue.key })).status).toBe(200);
    }
    expect(
      (await x.t.run((ctx) => ctx.db.query("rateLimits").collect())).filter(
        (b) => b.name === "agentKeyWrites",
      ),
    ).toEqual([]);
  });
});

describe("AC27: a cs-tracker run through /agent/v1/* only", () => {
  it("finds, reads, starts, comments on, moves and closes one issue, all attributed to the agent", async () => {
    const x = await setup();
    const target = await x.createIssue(x.s.teamA, "Tracker dry run target");
    await x.createIssue(x.s.teamA, "Another issue");
    const key = x.agent.key;

    const who = await call(x.t, "agent.whoami", key);
    expect(who.json.data.teams.map((team: Json) => team.key)).toContain("TMA");

    const found = await call(x.t, "issues.list", key, { teamKey: "TMA", text: "dry run" });
    expect(found.json.data.issues.map((issue: Json) => issue.key)).toEqual([target.key]);

    const read = await call(x.t, "issues.get", key, { key: target.key });
    expect(read.json.data.issue.key).toBe(target.key);
    const statuses = await call(x.t, "statuses.list", key, { teamKey: "TMA" });
    const completed = statuses.json.data.statuses.find((row: Json) => row.category === "completed");

    const started = await call(x.t, "issues.start", key, {
      key: target.key,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
    });
    expect(started.status).toBe(200);

    const commentOperation = newLogicalId();
    const commented = await call(x.t, "comments.create", key, {
      key: target.key,
      operationId: commentOperation,
      body: "Working on it",
    });
    expect(commented.status).toBe(200);

    const closeOperation = newLogicalId();
    const closed = await call(x.t, "issues.update", key, {
      key: target.key,
      operationId: closeOperation,
      patch: { statusId: completed.id },
      body: { operationId: newLogicalId(), baseRev: 0, content: doc("Done, see the PR") },
    });
    expect(closed.status).toBe(200);

    const released = await call(x.t, "leases.release", key, {
      key: target.key,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
    });
    expect(released.status).toBe(200);

    const row = await x.issueRow(target.issueId);
    expect(row!.statusId).toBe(completed.id);
    expect(row!.completedAt).toBeDefined();

    const activity = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId: target.issueId,
    });
    const byAgent = activity.filter((entry) => entry.actor.kind === "agent");
    expect(byAgent.length).toBeGreaterThanOrEqual(2);
    for (const entry of byAgent) {
      expect(entry.actor.id).toBe(x.agent.agentId);
      expect(entry.onBehalfOf).toMatchObject({ kind: "member", id: x.s.bob.memberId, name: "Bob" });
    }
    expect(activity.filter((entry) => entry.actor.kind === "member")).toHaveLength(1);

    const comments = await call(x.t, "comments.list", key, { key: target.key });
    expect(comments.json.data.comments).toHaveLength(1);
    expect(comments.json.data.comments[0].author).toEqual({ kind: "agent", id: x.agent.agentId });
    const [commentOp] = await x.operationsOf(commentOperation);
    expect(commentOp!.onBehalfOf).toEqual({ kind: "member", id: x.s.bob.memberId });
  });
});
