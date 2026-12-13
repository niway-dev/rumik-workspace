import { formatBranchName } from "@rumik/domain/git";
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
    // Only the lease create operation was written.
    expect(after.operationCount).toBe(before.operationCount + 1);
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
    expect(ops.map((op) => op.rootKind).sort()).toEqual(["issue", "issueLease"]);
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
