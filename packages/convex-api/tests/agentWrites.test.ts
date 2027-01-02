import { formatBranchName } from "@rumik/domain/git";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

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

const TOKEN = "lease-token-".padEnd(43, "x");
const OTHER_TOKEN = "other-token-".padEnd(43, "y");

/** Olivia (owner), Bob (teams A and B) with an agent; Alice (team A) can own a second agent. */
async function setup(opts: { scopes?: Scope[]; teamIds?: string[] } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    ...(opts.scopes === undefined ? {} : { scopes: opts.scopes }),
    ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
  });
  const statuses = await t.run((ctx) =>
    ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", s.workspaceId).eq("teamId", s.teamA))
      .collect(),
  );
  const startedIds = statuses
    .filter((row) => row.category === "started")
    .sort((a, b) => a.position - b.position)
    .map((row) => row.id);
  const statusOf = (category: string) => statuses.find((row) => row.category === category)!.id;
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
  return { t, s, w, olivia, agent, statusOf, startedIds, createIssue };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const operations = (x: Setup) => x.t.run((ctx) => ctx.db.query("operations").collect());
const issueRow = (x: Setup, issueId: string) =>
  x.t.run((ctx) =>
    ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", issueId))
      .first(),
  );
const leaseRows = (x: Setup) => x.t.run((ctx) => ctx.db.query("issueLeases").collect());

/** Everything `issues.start` could change on an issue, for a "nothing changed" comparison. */
async function snapshot(x: Setup, issueId: string) {
  return {
    issue: await issueRow(x, issueId),
    leases: await leaseRows(x),
    operationCount: (await operations(x)).length,
  };
}

const startBody = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  operationId: newLogicalId(),
  leaseToken: TOKEN,
  ...extra,
});

describe("AC12: issues.start", () => {
  it("claims a backlog issue, assigns the delegator, moves it to the first started status", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Fix the login page");
    const before = await issueRow(x, issueId);
    expect(before!.statusId).toBe(x.statusOf("backlog"));
    expect(before!.assigneeMemberId).toBeUndefined();

    const { status, json } = await call(x.t, "issues.start", x.agent.key, startBody(key));
    expect(status).toBe(200);
    expect(json.data.issue).toMatchObject({
      id: issueId,
      key,
      statusId: x.startedIds[0],
      assigneeMemberId: x.s.bob.memberId,
    });
    expect(json.data.branchName).toBe(
      formatBranchName({ key, title: "Fix the login page", labelNames: [], teamKey: "TMA" }),
    );
    expect(json.data.lease.holder).toMatchObject({
      agentId: x.agent.agentId,
      onBehalfOfMemberId: x.s.bob.memberId,
    });
    expect(json.data.lease.holder.expiresAt).toBeGreaterThan(Date.now());
    const after = await issueRow(x, issueId);
    expect(after!.statusId).toBe(x.startedIds[0]);
    expect(after!.assigneeMemberId).toBe(x.s.bob.memberId);
    // The status and assignee change is one update; the claim leaves the issue's rev alone.
    expect(after!.rev).toBe(before!.rev + 1);
  });

  it("uses typeOverride in the branch name", async () => {
    const x = await setup();
    const { key } = await x.createIssue(x.s.teamA, "Tidy the build");
    const { status, json } = await call(
      x.t,
      "issues.start",
      x.agent.key,
      startBody(key, { typeOverride: "chore" }),
    );
    expect(status).toBe(200);
    expect(json.data.branchName).toBe(
      formatBranchName({
        key,
        title: "Tidy the build",
        labelNames: [],
        teamKey: "TMA",
        typeOverride: "chore",
      }),
    );
    expect(json.data.branchName.startsWith("chore/")).toBe(true);
  });

  it("moves an unstarted issue too", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Todo item", {
      statusId: x.statusOf("unstarted"),
    });
    const { status } = await call(x.t, "issues.start", x.agent.key, startBody(key));
    expect(status).toBe(200);
    expect((await issueRow(x, issueId))!.statusId).toBe(x.startedIds[0]);
  });

  it("keeps an existing assignee", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Owned", {
      assigneeMemberId: x.s.olivia.memberId,
    });
    const { status, json } = await call(x.t, "issues.start", x.agent.key, startBody(key));
    expect(status).toBe(200);
    expect(json.data.issue.assigneeMemberId).toBe(x.s.olivia.memberId);
    const row = await issueRow(x, issueId);
    expect(row!.assigneeMemberId).toBe(x.s.olivia.memberId);
    expect(row!.statusId).toBe(x.startedIds[0]);
  });

  it("claims an already started issue without moving it or touching the issue", async () => {
    const x = await setup();
    const started = x.startedIds[x.startedIds.length - 1]!;
    const { issueId, key } = await x.createIssue(x.s.teamA, "Underway", {
      statusId: started,
      assigneeMemberId: x.s.olivia.memberId,
    });
    const before = await snapshot(x, issueId);
    const { status, json } = await call(x.t, "issues.start", x.agent.key, startBody(key));
    expect(status).toBe(200);
    expect(json.data.issue.statusId).toBe(started);
    const after = await snapshot(x, issueId);
    expect(after.issue).toEqual(before.issue);
    expect(after.leases).toHaveLength(1);
    // The lease create and the assignee's agent-lease notification were written; the issue was not.
    expect(after.operationCount).toBe(before.operationCount + 2);
  });

  it("refuses an archived issue with 409 archived and changes nothing", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Gone");
    await x.olivia.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId,
    });
    const before = await snapshot(x, issueId);
    const { status, json } = await call(x.t, "issues.start", x.agent.key, startBody(key));
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "CONFLICT", data: { reason: "archived" } });
    expect(await snapshot(x, issueId)).toEqual(before);
  });

  it("refuses another agent's unexpired lease with 409 leased and changes nothing", async () => {
    const x = await setup();
    const other = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
    });
    const { issueId, key } = await x.createIssue(x.s.teamA, "Contended");
    expect((await call(x.t, "issues.start", other.key, startBody(key))).status).toBe(200);
    const before = await snapshot(x, issueId);
    const { status, json } = await call(
      x.t,
      "issues.start",
      x.agent.key,
      startBody(key, { leaseToken: OTHER_TOKEN }),
    );
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "CONFLICT", data: { reason: "leased" } });
    expect(await snapshot(x, issueId)).toEqual(before);
    expect((await issueRow(x, issueId))!.assigneeMemberId).toBe(x.s.alice.memberId);
  });

  it("refuses ifStatusId mismatch with 409 status and changes nothing", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Moved on");
    const before = await snapshot(x, issueId);
    const { status, json } = await call(
      x.t,
      "issues.start",
      x.agent.key,
      startBody(key, { ifStatusId: x.statusOf("unstarted") }),
    );
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "CONFLICT", data: { reason: "status" } });
    expect(await snapshot(x, issueId)).toEqual(before);
  });

  it("skips ifStatusId on a replay, because the first call already moved the issue", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Moved once", {
      statusId: x.statusOf("unstarted"),
    });
    const body = startBody(key, { ifStatusId: x.statusOf("unstarted") });
    const first = await call(x.t, "issues.start", x.agent.key, body);
    expect(first.status).toBe(200);
    expect(first.json.data.issue.statusId).toBe(x.startedIds[0]);
    const before = await snapshot(x, issueId);
    const second = await call(x.t, "issues.start", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json.data.lease).toEqual(first.json.data.lease);
    expect(second.json.data.issue.statusId).toBe(x.startedIds[0]);
    expect(await snapshot(x, issueId)).toEqual(before);
  });

  it("answers a key outside the team or of another workspace with NOT_FOUND and writes nothing", async () => {
    const x = await setup({ scopes: FULL });
    const { issueId, key } = await x.createIssue(x.s.teamA, "Team Private");
    const identity = identityFor("zoe@example.com");
    const zoe = x.t.withIdentity(identity);
    const { workspaceId } = await zoe.mutation(api.workspaces.createWorkspace, {
      name: "Other Studio",
      slug: "other-studio",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zoe",
      firstTeam: { name: "Other Team", key: "OTA" },
    });
    const otherMemberId = await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("members")
        .withIndex("by_ws_user", (q) =>
          q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
        )
        .first();
      return row!.id;
    });
    const otherWorkspace = await seedAgent(x.t, {
      workspaceId,
      memberId: otherMemberId,
      scopes: FULL,
    });
    const narrowed = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: FULL,
      teamIds: [x.s.teamB],
    });
    const before = await snapshot(x, issueId);
    for (const agent of [otherWorkspace, narrowed]) {
      const start = await call(
        x.t,
        "issues.start",
        agent.key,
        startBody(key, { ifStatusId: x.statusOf("backlog") }),
      );
      expect(start.status).toBe(404);
      expect(start.json.error.code).toBe("NOT_FOUND");
      const list = await call(x.t, "issues.list", agent.key, {
        teamKey: "TMA",
        statusId: x.statusOf("backlog"),
      });
      expect(list.status).toBe(404);
      expect(list.json.error.code).toBe("NOT_FOUND");
    }
    expect(await snapshot(x, issueId)).toEqual(before);
  });

  it("answers an unknown key with 404 and writes nothing", async () => {
    const x = await setup();
    const before = (await operations(x)).length;
    const { status, json } = await call(x.t, "issues.start", x.agent.key, startBody("RMK-999"));
    expect(status).toBe(404);
    expect(json.error.code).toBe("NOT_FOUND");
    expect((await operations(x)).length).toBe(before);
  });

  it("answers a retry with the same operationId with 200, the same lease and no new operation", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Retried");
    const body = startBody(key);
    const first = await call(x.t, "issues.start", x.agent.key, body);
    expect(first.status).toBe(200);
    const before = await snapshot(x, issueId);
    const second = await call(x.t, "issues.start", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json.data.lease).toEqual(first.json.data.lease);
    expect(second.json.data.branchName).toBe(first.json.data.branchName);
    expect(second.json.data.issue.statusId).toBe(x.startedIds[0]);
    expect(await snapshot(x, issueId)).toEqual(before);
  });

  it("refuses an unsafe runUrl and a bad TTL with 400 VALIDATION and changes nothing", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Validated");
    const before = await snapshot(x, issueId);
    const urls = [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "tauri://localhost/x",
      "http://example.com/run",
      "x".repeat(2049),
    ];
    for (const runUrl of urls) {
      const { status, json } = await call(
        x.t,
        "issues.start",
        x.agent.key,
        startBody(key, { runUrl }),
      );
      expect(status, runUrl).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
    for (const ttlMinutes of [0, 61]) {
      const { status, json } = await call(
        x.t,
        "issues.start",
        x.agent.key,
        startBody(key, { ttlMinutes }),
      );
      expect(status, String(ttlMinutes)).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
    expect(await snapshot(x, issueId)).toEqual(before);
    const ok = await call(
      x.t,
      "issues.start",
      x.agent.key,
      startBody(key, { runUrl: "https://ci.example.com/run/1", ttlMinutes: 30 }),
    );
    expect(ok.status).toBe(200);
    expect(ok.json.data.lease.holder.runUrl).toBe("https://ci.example.com/run/1");
  });

  it("attributes the lease and issue operations to the agent, its delegator and the request source", async () => {
    const x = await setup();
    const { issueId, key } = await x.createIssue(x.s.teamA, "Attributed");
    const body = startBody(key);
    const { status } = await call(x.t, "issues.start", x.agent.key, body, {
      "rumik-client": "mcp",
    });
    expect(status).toBe(200);
    const ops = (await operations(x)).filter((op) => op.actor.kind === "agent");
    expect(ops.map((op) => op.rootKind).sort()).toEqual(["issue", "issueLease", "notification"]);
    for (const op of ops) {
      expect(op.actor).toEqual({ kind: "agent", id: x.agent.agentId });
      expect(op.onBehalfOf).toEqual({ kind: "member", id: x.s.bob.memberId });
      expect(op.source).toBe("mcp");
    }
    const issueOp = ops.find((op) => op.rootKind === "issue")!;
    expect(issueOp.operationId).toBe(`${body.operationId}:issue`);
    expect(issueOp.rootId).toBe(issueId);
  });
});

const FULL: Scope[] = ["read", "drafts:write", "lease", "publish"];

const changesetRows = (x: Setup) => x.t.run((ctx) => ctx.db.query("changesets").collect());
const changesetOpRows = (x: Setup) => x.t.run((ctx) => ctx.db.query("changesetOps").collect());

const createBody = (extra: Record<string, unknown> = {}) => ({
  operationId: newLogicalId(),
  issueId: newLogicalId(),
  teamKey: "TMA",
  title: "From an agent",
  ...extra,
});

function expectAgentAttribution(
  x: Setup,
  ops: Awaited<ReturnType<typeof operations>>,
  source: "cli" | "mcp",
) {
  expect(ops.length).toBeGreaterThan(0);
  for (const op of ops) {
    expect(op.actor).toEqual({ kind: "agent", id: x.agent.agentId });
    expect(op.onBehalfOf).toEqual({ kind: "member", id: x.s.bob.memberId });
    expect(op.source).toBe(source);
  }
}

describe("AC9 and AC13: issues.create", () => {
  it("without publish writes a changeset in the delegator's scope and no issue", async () => {
    const x = await setup();
    const body = createBody({ priority: 2 });
    const { status, json } = await call(x.t, "issues.create", x.agent.key, body);
    expect(status).toBe(200);
    expect(json.data).toEqual({ draft: true, changesetId: expect.any(String) });

    const [changeset] = await changesetRows(x);
    expect(changeset).toMatchObject({
      id: json.data.changesetId,
      scopeKey: `user:${x.s.bob.memberId}`,
      ownerMemberId: x.s.bob.memberId,
      createdBy: { kind: "agent", id: x.agent.agentId },
      source: "cli",
      status: "open",
      opCount: 1,
    });
    const [op] = await changesetOpRows(x);
    expect(op).toMatchObject({
      id: body.operationId,
      opType: "create",
      targetId: body.issueId,
      targetScopeKey: `team:${x.s.teamA}`,
      createdBy: { kind: "agent", id: x.agent.agentId },
      patch: { issueId: body.issueId, teamId: x.s.teamA, title: "From an agent", priority: 2 },
    });
    expect(await issueRow(x, body.issueId)).toBeNull();
    expectAgentAttribution(
      x,
      (await operations(x)).filter((entry) => entry.actor.kind === "agent"),
      "cli",
    );
  });

  it("takes the changeset's source from the Rumik-Client header", async () => {
    const x = await setup();
    const { status } = await call(x.t, "issues.create", x.agent.key, createBody(), {
      "rumik-client": "mcp",
    });
    expect(status).toBe(200);
    expect((await changesetRows(x))[0]!.source).toBe("mcp");
    expectAgentAttribution(
      x,
      (await operations(x)).filter((entry) => entry.actor.kind === "agent"),
      "mcp",
    );
  });

  it("answers a retry of the draft with 200, the same changesetId and no new row or operation", async () => {
    const x = await setup();
    const body = createBody();
    const first = await call(x.t, "issues.create", x.agent.key, body);
    const operationCount = (await operations(x)).length;
    const second = await call(x.t, "issues.create", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json.data).toEqual({ ...first.json.data, replayed: true });
    expect(await changesetRows(x)).toHaveLength(1);
    expect(await changesetOpRows(x)).toHaveLength(1);
    expect((await operations(x)).length).toBe(operationCount);
  });

  it("with publish creates the live issue, attributed to the agent, and a retry replays it", async () => {
    const x = await setup({ scopes: FULL });
    const body = createBody();
    const first = await call(x.t, "issues.create", x.agent.key, body, { "rumik-client": "mcp" });
    expect(first.status).toBe(200);
    expect(first.json.data).toMatchObject({ draft: false, issueId: body.issueId });
    expect(first.json.data.key).toBe(`RMK-${first.json.data.number}`);
    expect(await changesetRows(x)).toHaveLength(0);
    expect((await issueRow(x, body.issueId))!.title).toBe("From an agent");

    const count = (await operations(x)).length;
    const second = await call(x.t, "issues.create", x.agent.key, body, { "rumik-client": "mcp" });
    expect(second.status).toBe(200);
    expect(second.json.data).toEqual({ ...first.json.data, replayed: true });
    expect((await operations(x)).length).toBe(count);
    expectAgentAttribution(
      x,
      (await operations(x)).filter((entry) => entry.actor.kind === "agent"),
      "mcp",
    );
  });

  it("answers an unknown team with 404 and refuses an operationId used on another operation with 409", async () => {
    const x = await setup();
    expect(
      (await call(x.t, "issues.create", x.agent.key, createBody({ teamKey: "NOPE" }))).status,
    ).toBe(404);
    const { key } = await x.createIssue(x.s.teamA, "Started elsewhere");
    const used = startBody(key);
    expect((await call(x.t, "issues.start", x.agent.key, used)).status).toBe(200);
    const reuse = createBody({ operationId: used.operationId });
    const draft = await call(x.t, "issues.create", x.agent.key, reuse);
    expect(draft.status).toBe(409);
    const publisher = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: FULL,
    });
    const live = await call(x.t, "issues.create", publisher.key, reuse);
    expect(live.status).toBe(409);
  });

  it("refuses a key without drafts:write with 403 reason scope", async () => {
    const x = await setup({ scopes: ["read", "lease"] });
    const { status, json } = await call(x.t, "issues.create", x.agent.key, createBody());
    expect(status).toBe(403);
    expect(json.error.data).toMatchObject({ reason: "scope" });
  });
});

describe("AC9 and AC13: drafts.create and drafts.publish", () => {
  const updateOp = (issueId: string, teamId: string, baseRev: number, patch: object) => ({
    opType: "update",
    targetKind: "issue",
    targetId: issueId,
    targetScopeKey: `team:${teamId}`,
    baseRev,
    patch,
  });

  it("refuses an archive op in a draft with 400 on opType", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "To keep");
    const row = (await issueRow(x, issue.issueId))!;
    const before = (await operations(x)).length;
    const response = await call(x.t, "drafts.create", x.agent.key, {
      operationId: newLogicalId(),
      changesetId: newLogicalId(),
      op: {
        opType: "archive",
        targetKind: "issue",
        targetId: issue.issueId,
        targetScopeKey: `team:${x.s.teamA}`,
        baseRev: row.rev,
        patch: {},
      },
    });
    expect(response.status).toBe(400);
    expect((await operations(x)).length).toBe(before);
  });

  it("creates the changeset on the first call and appends to it on the next, replay-safe", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "To rename");
    const row = (await issueRow(x, issue.issueId))!;
    const changesetId = newLogicalId();
    const first = {
      operationId: newLogicalId(),
      changesetId,
      op: updateOp(issue.issueId, x.s.teamA, row.rev, { title: "Renamed" }),
    };
    const one = await call(x.t, "drafts.create", x.agent.key, first);
    expect(one.status).toBe(200);
    expect(one.json.data).toEqual({ changesetId, opCount: 1 });
    expect((await changesetRows(x))[0]).toMatchObject({
      name: "Agent draft",
      createdBy: { kind: "agent", id: x.agent.agentId },
      scopeKey: `user:${x.s.bob.memberId}`,
    });

    const count = (await operations(x)).length;
    const retry = await call(x.t, "drafts.create", x.agent.key, first);
    expect(retry.status).toBe(200);
    expect(retry.json.data).toEqual(one.json.data);
    expect((await operations(x)).length).toBe(count);

    const second = await call(x.t, "drafts.create", x.agent.key, {
      operationId: newLogicalId(),
      changesetId,
      name: "ignored on append",
      op: updateOp(issue.issueId, x.s.teamA, row.rev, { priority: 3 }),
    });
    expect(second.json.data).toEqual({ changesetId, opCount: 2 });
    expect(await changesetRows(x)).toHaveLength(1);
  });

  it("uses a given name for a new changeset", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Named");
    const row = (await issueRow(x, issue.issueId))!;
    await call(x.t, "drafts.create", x.agent.key, {
      operationId: newLogicalId(),
      changesetId: newLogicalId(),
      name: "Refactor batch",
      op: updateOp(issue.issueId, x.s.teamA, row.rev, { priority: 1 }),
    });
    expect((await changesetRows(x))[0]!.name).toBe("Refactor batch");
  });

  it("refuses to append to or publish a changeset of the delegator or of another agent", async () => {
    const x = await setup({ scopes: FULL });
    const issue = await x.createIssue(x.s.teamA, "Shared");
    const row = (await issueRow(x, issue.issueId))!;
    const op = updateOp(issue.issueId, x.s.teamA, row.rev, { priority: 2 });
    const bob = x.t.withIdentity(x.s.bob.identity);

    const mine = newLogicalId();
    await bob.mutation(api.changesets.createChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId: mine,
      name: "Bob's own draft",
    });
    await bob.mutation(api.changesets.appendChangesetOp, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId: mine,
      op,
    });

    const sibling = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: FULL,
    });
    const theirs = newLogicalId();
    const made = await call(x.t, "drafts.create", sibling.key, {
      operationId: newLogicalId(),
      changesetId: theirs,
      op,
    });
    expect(made.status).toBe(200);

    const before = (await operations(x)).length;
    for (const changesetId of [mine, theirs]) {
      const append = await call(x.t, "drafts.create", x.agent.key, {
        operationId: newLogicalId(),
        changesetId,
        op,
      });
      expect(append.status, "append").toBe(403);
      expect(append.json.error.data).toMatchObject({ reason: "agent" });
      const publish = await call(x.t, "drafts.publish", x.agent.key, {
        operationId: newLogicalId(),
        changesetId,
      });
      expect(publish.status, "publish").toBe(403);
      expect(publish.json.error.data).toMatchObject({ reason: "agent" });
    }
    expect((await operations(x)).length).toBe(before);
    expect((await issueRow(x, issue.issueId))!.rev).toBe(row.rev);

    const unknown = await call(x.t, "drafts.publish", x.agent.key, {
      operationId: newLogicalId(),
      changesetId: newLogicalId(),
    });
    expect(unknown.status).toBe(404);
  });

  it("refuses drafts.publish to a key without publish, and leaves the changeset open", async () => {
    const x = await setup();
    const body = createBody();
    const draft = await call(x.t, "issues.create", x.agent.key, body);
    const { status, json } = await call(x.t, "drafts.publish", x.agent.key, {
      operationId: newLogicalId(),
      changesetId: draft.json.data.changesetId,
    });
    expect(status).toBe(403);
    expect(json.error.data).toMatchObject({ reason: "scope" });
    expect((await changesetRows(x))[0]!.status).toBe("open");
    expect(await issueRow(x, body.issueId)).toBeNull();
  });

  it("publishes a draft with publish: live operations attributed to the agent, replay-safe", async () => {
    const x = await setup({ scopes: FULL });
    const existing = await x.createIssue(x.s.teamA, "To update");
    const row = (await issueRow(x, existing.issueId))!;
    const created = createBody({ title: "Drafted issue" });
    // The draft needs `publish`-less behaviour: a key with `publish` writes live, so build it by hand.
    const changesetId = newLogicalId();
    const target = {
      operationId: newLogicalId(),
      changesetId,
      op: updateOp(existing.issueId, x.s.teamA, row.rev, { title: "Updated by draft" }),
    };
    expect((await call(x.t, "drafts.create", x.agent.key, target)).status).toBe(200);
    expect(
      (
        await call(x.t, "drafts.create", x.agent.key, {
          operationId: created.operationId,
          changesetId,
          op: {
            opType: "create",
            targetKind: "issue",
            targetId: created.issueId,
            targetScopeKey: `team:${x.s.teamA}`,
            patch: { issueId: created.issueId, teamId: x.s.teamA, title: "Drafted issue" },
          },
        })
      ).status,
    ).toBe(200);

    const before = (await operations(x)).length;
    const body = { operationId: newLogicalId(), changesetId };
    const first = await call(x.t, "drafts.publish", x.agent.key, body, { "rumik-client": "mcp" });
    expect(first.status).toBe(200);
    expect(first.json.data.published).toHaveLength(2);
    expect((await issueRow(x, existing.issueId))!.title).toBe("Updated by draft");
    expect((await issueRow(x, created.issueId))!.title).toBe("Drafted issue");
    expect((await changesetRows(x))[0]!.status).toBe("published");

    const written = (await operations(x)).slice(before);
    expect(written.map((op) => op.rootKind).sort()).toEqual(["changeset", "issue", "issue"]);
    expectAgentAttribution(x, written, "mcp");

    const count = (await operations(x)).length;
    const replay = await call(x.t, "drafts.publish", x.agent.key, body, { "rumik-client": "mcp" });
    expect(replay.status).toBe(200);
    expect(replay.json.data).toEqual(first.json.data);
    expect((await operations(x)).length).toBe(count);
  });

  it("answers a stale draft with 409 stale and writes nothing", async () => {
    const x = await setup({ scopes: FULL });
    const issue = await x.createIssue(x.s.teamA, "Moving target");
    const row = (await issueRow(x, issue.issueId))!;
    const changesetId = newLogicalId();
    await call(x.t, "drafts.create", x.agent.key, {
      operationId: newLogicalId(),
      changesetId,
      op: updateOp(issue.issueId, x.s.teamA, row.rev, { title: "Agent rename" }),
    });
    await x.olivia.mutation(api.issues.updateIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: issue.issueId,
      patch: { title: "Human rename" },
    });
    const before = (await operations(x)).length;
    const { status, json } = await call(x.t, "drafts.publish", x.agent.key, {
      operationId: newLogicalId(),
      changesetId,
    });
    expect(status).toBe(409);
    expect(json.error.data).toMatchObject({ reason: "stale" });
    expect((await operations(x)).length).toBe(before);
    expect((await issueRow(x, issue.issueId))!.title).toBe("Human rename");
  });

  it("answers a publish after the delegator left the target team with 403 ACCESS_LOST", async () => {
    const x = await setup({ scopes: FULL });
    const issue = await x.createIssue(x.s.teamB, "In B");
    const row = (await issueRow(x, issue.issueId))!;
    const changesetId = newLogicalId();
    const made = await call(x.t, "drafts.create", x.agent.key, {
      operationId: newLogicalId(),
      changesetId,
      op: updateOp(issue.issueId, x.s.teamB, row.rev, { title: "Late rename" }),
    });
    expect(made.status).toBe(200);
    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: x.s.bob.memberId,
    });
    const before = (await operations(x)).length;
    const { status, json } = await call(x.t, "drafts.publish", x.agent.key, {
      operationId: newLogicalId(),
      changesetId,
    });
    expect(status).toBe(403);
    expect(json.error.code).toBe("ACCESS_LOST");
    expect((await operations(x)).length).toBe(before);
    expect((await issueRow(x, issue.issueId))!.title).toBe("In B");
  });
});

describe("write routes record key use", () => {
  it("sets lastUsedAt on a key that only ever writes", async () => {
    const x = await setup({ scopes: FULL });
    const { key } = await x.createIssue(x.s.teamA, "Write only");
    expect((await call(x.t, "issues.start", x.agent.key, startBody(key))).status).toBe(200);
    const used = await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", x.agent.keyHash))
        .first();
      return row!.lastUsedAt ?? null;
    });
    expect(used).not.toBeNull();
  });
});

describe("AC10: writes follow the delegator's current teams", () => {
  it("refuses issues.start and issues.create on team B after the delegator leaves B", async () => {
    const x = await setup({ scopes: FULL });
    const inB = await x.createIssue(x.s.teamB, "In B");
    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: x.s.bob.memberId,
    });
    const inScopeB = async () =>
      (await operations(x)).filter((op) => op.scopeKey === `team:${x.s.teamB}`).length;
    const before = { scoped: await inScopeB(), all: (await operations(x)).length };

    const start = await call(x.t, "issues.start", x.agent.key, startBody(inB.key));
    expect([403, 404]).toContain(start.status);
    const create = await call(x.t, "issues.create", x.agent.key, createBody({ teamKey: "TMB" }));
    expect([403, 404]).toContain(create.status);
    const draftOnly = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
    });
    const draft = await call(x.t, "issues.create", draftOnly.key, createBody({ teamKey: "TMB" }));
    expect([403, 404]).toContain(draft.status);

    expect(await inScopeB()).toBe(before.scoped);
    expect((await operations(x)).length).toBe(before.all);
    expect(await leaseRows(x)).toHaveLength(0);
  });

  it("does not replay an earlier draft of team B once the delegator left B, nor under another team", async () => {
    const x = await setup();
    const body = createBody({ teamKey: "TMB" });
    expect((await call(x.t, "issues.create", x.agent.key, body)).status).toBe(200);
    expect(
      (await call(x.t, "issues.create", x.agent.key, { ...body, teamKey: "TMA" })).status,
    ).toBe(409);
    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: x.s.bob.memberId,
    });
    expect([403, 404]).toContain((await call(x.t, "issues.create", x.agent.key, body)).status);
  });
});

describe("AC13: the lease holder in the feed and in route responses", () => {
  it("carries the holder fields to the delegator's feed and never tokenHash or expireJobId", async () => {
    const x = await setup();
    const { key } = await x.createIssue(x.s.teamA, "Watched");
    const start = await call(
      x.t,
      "issues.start",
      x.agent.key,
      startBody(key, { runUrl: "https://ci.example.com/run/7" }),
    );
    expect(start.status).toBe(200);
    const holderFields = [
      "agentId",
      "agentName",
      "onBehalfOfMemberId",
      "claimedAt",
      "expiresAt",
      "runUrl",
    ];
    expect(Object.keys(start.json.data.lease.holder).sort()).toEqual([...holderFields].sort());
    expect(start.text).not.toContain("tokenHash");
    expect(start.text).not.toContain("expireJobId");
    expect(start.text).not.toContain(TOKEN);

    const bob = x.t.withIdentity(x.s.bob.identity);
    const scopeA = `team:${x.s.teamA}`;
    const heads = await bob.query(api.sync.syncHeads, x.w);
    const pulled = await bob.query(api.sync.syncPull, {
      ...x.w,
      clientAccessVersion: heads.accessVersion,
      cursors: { [scopeA]: 0 },
    });
    expect(pulled.kind).toBe("ok");
    const feed = JSON.stringify(pulled);
    expect(feed).not.toContain("tokenHash");
    expect(feed).not.toContain("expireJobId");
    if (pulled.kind !== "ok") throw new Error("unreachable");
    const leaseOp = pulled.scopes
      .find((scope) => scope.scopeKey === scopeA)!
      .ops.find((op) => op.rootKind === "issueLease" && op.kind === "create")!;
    expect((leaseOp.patch as { holder: object }).holder).toMatchObject({
      agentId: x.agent.agentId,
      agentName: "Test agent",
      onBehalfOfMemberId: x.s.bob.memberId,
      runUrl: "https://ci.example.com/run/7",
    });

    const bootstrap = await bob.query(api.sync.bootstrapScope, { ...x.w, scopeKey: scopeA });
    const bootstrapped = JSON.stringify(bootstrap);
    expect(bootstrapped).not.toContain("tokenHash");
    expect(bootstrapped).not.toContain("expireJobId");

    const get = await call(x.t, "issues.get", x.agent.key, { key });
    expect(Object.keys(get.json.data.lease.holder).sort()).toEqual([...holderFields].sort());
    expect(get.text).not.toContain("tokenHash");
    expect(get.text).not.toContain("expireJobId");
  });
});

describe("AC11: the write bucket covers the new routes", () => {
  it("counts issues.create against the key's own bucket", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup();
    const other = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
    });
    for (let i = 0; i < 60; i += 1) {
      const { status } = await call(x.t, "issues.start", x.agent.key, startBody("RMK-999"));
      expect(status, `write ${i + 1}`).toBe(404);
    }
    const limited = await call(x.t, "issues.create", x.agent.key, createBody());
    expect(limited.status).toBe(429);
    expect(limited.json.error.code).toBe("RATE_LIMITED");
    expect((await call(x.t, "issues.create", other.key, createBody())).status).toBe(200);
  });
});
