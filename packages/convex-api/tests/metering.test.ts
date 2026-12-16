import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { AGENT_KEY_TOUCH_INTERVAL_MS, shouldTouchAgentKey } from "../convex/lib/guard";
import {
  MAX_METER_TAG_BYTES,
  emitMeterTag,
  formatMeterTag,
  isMeteringLogEnabled,
  meterTagByteLength,
  type MeterActorType,
  type MeterOpClass,
} from "../convex/lib/metering";
import { hashToken } from "../convex/lib/tokens";
import { claimLease } from "../convex/model/leases";
import { loadIssue } from "../convex/model/issues";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, WORKSPACE_ID } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ALL_ACTORS: readonly MeterActorType[] = ["member", "agent", "system"];
const ALL_OPS: readonly MeterOpClass[] = [
  "read",
  "write",
  "http",
  "rate_limit",
  "key_touch",
  "job",
];

type ParsedTag = { _m: number; ws: string; act: string; op: string };

function collectMeterLines(spy: ReturnType<typeof vi.spyOn>): string[] {
  const lines: string[] = [];
  for (const call of spy.mock.calls) {
    const first = call[0];
    if (typeof first === "string" && first.startsWith('{"_m":1,')) {
      lines.push(first);
    }
  }
  return lines;
}

describe("metering tag formatting and byte budget", () => {
  it("keeps every (actor, op) combination with a UUIDv7 workspaceId strictly under 100 UTF-8 bytes", () => {
    for (const act of ALL_ACTORS) {
      for (const op of ALL_OPS) {
        const line = formatMeterTag({ ws: WORKSPACE_ID, act, op });
        expect(line, `${act}:${op}`).not.toBeNull();
        const bytes = meterTagByteLength(line!);
        expect(bytes, `${act}:${op} = ${line}`).toBeLessThan(100);
        expect(bytes).toBeLessThanOrEqual(MAX_METER_TAG_BYTES);
        const parsed = JSON.parse(line!) as Record<string, unknown>;
        expect(Object.keys(parsed).sort()).toEqual(["_m", "act", "op", "ws"]);
        expect(parsed).toEqual({ _m: 1, ws: WORKSPACE_ID, act, op });
      }
    }
  });

  it("refuses blank or oversized workspace ids instead of exceeding 99 UTF-8 bytes", () => {
    expect(formatMeterTag({ ws: "", act: "member", op: "read" })).toBeNull();
    expect(formatMeterTag({ ws: "   ", act: "member", op: "read" })).toBeNull();
    expect(formatMeterTag({ ws: "w".repeat(80), act: "member", op: "read" })).toBeNull();
    // Multi-byte UTF-8 characters count by UTF-8 byte length, not JS string `.length`.
    expect(formatMeterTag({ ws: "é".repeat(40), act: "system", op: "rate_limit" })).toBeNull();
  });

  it("is strictly opt-in via METERING_LOG_STREAMS === 'true'", () => {
    expect(isMeteringLogEnabled({})).toBe(false);
    expect(isMeteringLogEnabled({ METERING_LOG_STREAMS: "false" })).toBe(false);
    expect(isMeteringLogEnabled({ METERING_LOG_STREAMS: "1" })).toBe(false);
    expect(isMeteringLogEnabled({ METERING_LOG_STREAMS: "TRUE" })).toBe(false);
    expect(isMeteringLogEnabled({ METERING_LOG_STREAMS: "true" })).toBe(true);

    const written: string[] = [];
    expect(
      emitMeterTag(
        { ws: WORKSPACE_ID, act: "member", op: "read" },
        { env: {}, write: (line) => written.push(line) },
      ),
    ).toBeNull();
    expect(written).toEqual([]);

    const emitted = emitMeterTag(
      { ws: WORKSPACE_ID, act: "member", op: "read" },
      { env: { METERING_LOG_STREAMS: "true" }, write: (line) => written.push(line) },
    );
    expect(emitted).not.toBeNull();
    expect(written).toEqual([emitted]);
  });
});

describe("shouldTouchAgentKey", () => {
  it("returns true when unset or at/past the 60s interval, and false inside the window", () => {
    const t0 = 1_700_000_000_000;
    expect(shouldTouchAgentKey(undefined, t0)).toBe(true);
    expect(shouldTouchAgentKey(t0, t0)).toBe(false);
    expect(shouldTouchAgentKey(t0, t0 + AGENT_KEY_TOUCH_INTERVAL_MS - 1)).toBe(false);
    expect(shouldTouchAgentKey(t0, t0 + AGENT_KEY_TOUCH_INTERVAL_MS)).toBe(true);
    expect(shouldTouchAgentKey(t0, t0 + AGENT_KEY_TOUCH_INTERVAL_MS + 5_000)).toBe(true);
  });
});

describe("Convex function correlation tag emission", () => {
  it("emits zero meter tags when METERING_LOG_STREAMS is unset", async () => {
    vi.stubEnv("METERING_LOG_STREAMS", "");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);

    await olivia.query(api.issues.listTeamIssues, {
      workspaceId: s.workspaceId,
      teamId: s.teamA,
    });
    expect(collectMeterLines(logSpy)).toEqual([]);
  });

  it("emits <100-byte zero-PII tags on guardedQuery and guardedMutation with zero extra DB writes on reads", async () => {
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);

    logSpy.mockClear();
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      issueId,
      teamId: s.teamA,
      title: "Secret roadmap title",
    });
    const writeLines = collectMeterLines(logSpy);
    expect(writeLines).toHaveLength(1);
    expect(meterTagByteLength(writeLines[0]!)).toBeLessThan(100);
    expect(JSON.parse(writeLines[0]!) as ParsedTag).toEqual({
      _m: 1,
      ws: s.workspaceId,
      act: "member",
      op: "write",
    });

    const opsBefore = await t.run((ctx) => ctx.db.query("operations").collect());
    const issuesBefore = await t.run((ctx) => ctx.db.query("issues").collect());

    logSpy.mockClear();
    await olivia.query(api.issues.listTeamIssues, {
      workspaceId: s.workspaceId,
      teamId: s.teamA,
    });
    const readLines = collectMeterLines(logSpy);
    expect(readLines).toHaveLength(1);
    expect(meterTagByteLength(readLines[0]!)).toBeLessThan(100);
    expect(JSON.parse(readLines[0]!) as ParsedTag).toEqual({
      _m: 1,
      ws: s.workspaceId,
      act: "member",
      op: "read",
    });

    // Zero DB writes on query execution.
    expect(await t.run((ctx) => ctx.db.query("operations").collect())).toEqual(opsBefore);
    expect(await t.run((ctx) => ctx.db.query("issues").collect())).toEqual(issuesBefore);

    // Zero PII and zero scopeKey in any emitted tag.
    for (const line of [...writeLines, ...readLines]) {
      expect(line).not.toContain(s.olivia.identity.email);
      expect(line).not.toContain(s.olivia.identity.tokenIdentifier);
      expect(line).not.toContain(s.olivia.memberId);
      expect(line).not.toContain(s.teamA);
      expect(line).not.toContain("team:");
      expect(line).not.toContain("user:");
      expect(line).not.toContain("scopeKey");
      expect(line).not.toContain("Secret roadmap title");
    }
  });

  it("emits zero meter tags on unauthenticated calls", async () => {
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const t = newTest();
    const s = await seedWorkspace(t);

    logSpy.mockClear();
    await expect(
      t.query(api.issues.listTeamIssues, { workspaceId: s.workspaceId, teamId: s.teamA }),
    ).rejects.toThrow();
    const res = await t.fetch("/agent/v1/agent.whoami", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
    expect(collectMeterLines(logSpy)).toEqual([]);
  });

  it("throttles agent read touchKey mutations to at most once per minute, strips _agentMeta, and emits zero-PII tags", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const t = newTest();
    const s = await seedWorkspace(t);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      name: "Polling Agent",
      scopes: ["read", "drafts:write", "lease"],
    });

    const callRoute = async (route: string, body: unknown = {}) => {
      const response = await t.fetch(`/agent/v1/${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.key}` },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, text };
    };

    logSpy.mockClear();
    // 20 rapid reads at T=0: only the 1st read should invoke internal.agentAuth.touchKey.
    for (let i = 0; i < 20; i += 1) {
      const { status, text } = await callRoute("agent.whoami");
      expect(status).toBe(200);
      expect(text).not.toContain("_agentMeta");
    }

    const firstBurst = collectMeterLines(logSpy).map((line) => JSON.parse(line) as ParsedTag);
    expect(firstBurst.filter((tag) => tag.op === "read")).toHaveLength(20);
    expect(firstBurst.filter((tag) => tag.op === "http")).toHaveLength(20);
    expect(firstBurst.filter((tag) => tag.op === "key_touch")).toHaveLength(1);

    const firstTouchAt = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", agent.keyHash))
        .first();
      return row!.lastUsedAt;
    });
    expect(firstTouchAt).toBeDefined();

    // 30s later: 5 more reads trigger ZERO touchKey mutations and zero DB writes.
    vi.setSystemTime(Date.now() + 30_000);
    logSpy.mockClear();
    for (let i = 0; i < 5; i += 1) {
      const { status, text } = await callRoute("issues.list", { teamKey: "TMA" });
      expect(status).toBe(200);
      expect(text).not.toContain("_agentMeta");
    }
    const midWindow = collectMeterLines(logSpy).map((line) => JSON.parse(line) as ParsedTag);
    expect(midWindow.filter((tag) => tag.op === "read")).toHaveLength(5);
    expect(midWindow.filter((tag) => tag.op === "http")).toHaveLength(5);
    expect(midWindow.filter((tag) => tag.op === "key_touch")).toHaveLength(0);
    // Zero DB writes, not just zero tags: the stored `lastUsedAt` is still the first touch.
    const midWindowTouchAt = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", agent.keyHash))
        .first();
      return row!.lastUsedAt;
    });
    expect(midWindowTouchAt).toBe(firstTouchAt);

    // 31s later (61s since first touch): 5 reads trigger exactly ONE touchKey mutation.
    vi.setSystemTime(Date.now() + 31_000);
    logSpy.mockClear();
    for (let i = 0; i < 5; i += 1) {
      const { status } = await callRoute("agent.whoami");
      expect(status).toBe(200);
    }
    const afterWindowLines = collectMeterLines(logSpy);
    const afterWindow = afterWindowLines.map((line) => JSON.parse(line) as ParsedTag);
    expect(afterWindow.filter((tag) => tag.op === "key_touch")).toHaveLength(1);
    const secondTouchAt = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", agent.keyHash))
        .first();
      return row!.lastUsedAt;
    });
    expect(secondTouchAt).toBeGreaterThan(firstTouchAt!);

    // Agent write path emits rate_limit + http + write tags, all <100 bytes and zero PII.
    logSpy.mockClear();
    const created = await callRoute("issues.create", {
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamKey: "TMA",
      title: "Agent created issue",
    });
    expect(created.status).toBe(200);
    const writeLines = collectMeterLines(logSpy);
    const writeOps = writeLines.map((line) => (JSON.parse(line) as ParsedTag).op).sort();
    expect(writeOps).toEqual(["http", "rate_limit", "write"]);

    for (const line of [...afterWindowLines, ...writeLines]) {
      expect(meterTagByteLength(line)).toBeLessThan(100);
      expect(line).not.toContain(agent.key);
      expect(line).not.toContain(agent.keyHash);
      expect(line).not.toContain(agent.agentId);
      expect(line).not.toContain(s.alice.memberId);
      expect(line).not.toContain(s.alice.identity.email);
      expect(line).not.toContain("team:");
      expect(line).not.toContain("user:");
    }
  });

  it("emits a system job tag when leases.expire runs", async () => {
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      issueId,
      teamId: s.teamA,
      title: "Lease test",
    });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      scopes: ["read", "lease"],
    });
    const tokenHash = await hashToken("t".repeat(43));
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, issueId),
        operationId: newLogicalId(),
        tokenHash,
      }),
    );
    const leaseRow = await t.run(async (ctx) =>
      ctx.db
        .query("issueLeases")
        .withIndex("by_issue", (q) => q.eq("workspaceId", s.workspaceId).eq("issueId", issueId))
        .first(),
    );

    logSpy.mockClear();
    await t.mutation(internal.leases.expire, {
      leaseId: leaseRow!._id,
      tokenHash,
      expiresAt: leaseRow!.holder!.expiresAt,
    });
    const jobLines = collectMeterLines(logSpy);
    expect(jobLines).toHaveLength(1);
    expect(meterTagByteLength(jobLines[0]!)).toBeLessThan(100);
    expect(JSON.parse(jobLines[0]!) as ParsedTag).toEqual({
      _m: 1,
      ws: s.workspaceId,
      act: "system",
      op: "job",
    });
  });
});
