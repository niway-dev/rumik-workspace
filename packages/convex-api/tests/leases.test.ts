import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  claimLease,
  releaseAgentLease,
  releaseLease,
  renewLease,
  validateRunUrl,
  validateTtlMinutes,
} from "../convex/model/leases";
import { loadIssue } from "../convex/model/issues";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { feedSetup } from "./feed";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

const MINUTE = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: { code?: string; reason?: string; field?: string } }).data ?? null;
  }
}

/** Olivia (owner, leads A), Alice and Bob (members of A), Carol (admin, not in A), one issue in A. */
async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const carol = t.withIdentity(s.carol.identity);
  const issueId = newLogicalId();
  await olivia.mutation(api.issues.createIssue, {
    ...w,
    operationId: newLogicalId(),
    issueId,
    teamId: s.teamA,
    title: "Leased work",
  });
  const aliceAgent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    name: "Alice builder",
  });
  const bobAgent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    name: "Bob builder",
  });
  return { t, s, w, olivia, alice, bob, carol, issueId, aliceAgent, bobAgent };
}
type Setup = Awaited<ReturnType<typeof setup>>;

type Terms = { operationId?: string; tokenHash?: string; ttlMinutes?: number; runUrl?: string };

const claim = (x: Setup, agent: { keyHash: string }, terms: Terms = {}, issueId = x.issueId) =>
  runAsAgent(x.t, agent.keyHash, async (ctx) =>
    claimLease(ctx, ctx.access, {
      issue: await loadIssue(ctx, ctx.access, issueId),
      operationId: terms.operationId ?? newLogicalId(),
      tokenHash: terms.tokenHash ?? "hash-a",
      ...(terms.ttlMinutes === undefined ? {} : { ttlMinutes: terms.ttlMinutes }),
      ...(terms.runUrl === undefined ? {} : { runUrl: terms.runUrl }),
    }),
  );
const renew = (x: Setup, agent: { keyHash: string }, terms: Terms = {}, issueId = x.issueId) =>
  runAsAgent(x.t, agent.keyHash, (ctx) =>
    renewLease(ctx, ctx.access, {
      issueId,
      operationId: terms.operationId ?? newLogicalId(),
      tokenHash: terms.tokenHash ?? "hash-a",
      ...(terms.ttlMinutes === undefined ? {} : { ttlMinutes: terms.ttlMinutes }),
      ...(terms.runUrl === undefined ? {} : { runUrl: terms.runUrl }),
    }),
  );
const release = (x: Setup, agent: { keyHash: string }, terms: Terms = {}, issueId = x.issueId) =>
  runAsAgent(x.t, agent.keyHash, (ctx) =>
    releaseAgentLease(ctx, ctx.access, {
      issueId,
      operationId: terms.operationId ?? newLogicalId(),
      tokenHash: terms.tokenHash ?? "hash-a",
    }),
  );

const leaseRows = (t: TestConvex) => t.run((ctx) => ctx.db.query("issueLeases").collect());
const leaseOps = (t: TestConvex) =>
  t.run(async (ctx) =>
    (await ctx.db.query("operations").collect()).filter((op) => op.rootKind === "issueLease"),
  );
const issueRow = (t: TestConvex, id: string) =>
  t.run((ctx) =>
    ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );
const jobs = (t: TestConvex, state: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.state.kind === state,
    ),
  );
const activity = (x: Setup) =>
  x.olivia.query(api.issues.listIssueActivity, { ...x.w, issueId: x.issueId });

describe("validators", () => {
  it("validateTtlMinutes defaults to 15 and accepts integers 1 to 60", () => {
    expect(validateTtlMinutes()).toBe(15);
    expect(validateTtlMinutes(1)).toBe(1);
    expect(validateTtlMinutes(60)).toBe(60);
    for (const bad of [0, 61, 1.5, -3, Number.NaN]) {
      expect(() => validateTtlMinutes(bad)).toThrow(
        expect.objectContaining({
          data: expect.objectContaining({ code: "VALIDATION", field: "ttlMinutes" }),
        }),
      );
    }
  });

  it("validateRunUrl accepts https and http on localhost or 127.0.0.1 only", () => {
    expect(validateRunUrl()).toBeUndefined();
    expect(validateRunUrl("https://ci.example.com/run/1")).toBe("https://ci.example.com/run/1");
    expect(validateRunUrl("http://localhost:3000/run")).toBe("http://localhost:3000/run");
    expect(validateRunUrl("http://127.0.0.1/run")).toBe("http://127.0.0.1/run");
    const bad = [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "tauri://localhost/x",
      "/runs/1",
      "not a url",
      "http://example.com/run",
      "https://ci.example.com@evil.example/run",
      "https://user:secret@ci.example.com/run",
      `https://example.com/${"a".repeat(2049 - "https://example.com/".length)}`,
    ];
    for (const value of bad) {
      expect(() => validateRunUrl(value), value).toThrow(
        expect.objectContaining({
          data: expect.objectContaining({ code: "VALIDATION", field: "runUrl" }),
        }),
      );
    }
    const longest = `https://example.com/${"a".repeat(2048 - "https://example.com/".length)}`;
    expect(validateRunUrl(longest)).toBe(longest);
  });
});

describe("claimLease", () => {
  it("creates the row and one create operation on the lease root, never touching the issue", async () => {
    const x = await setup();
    const issueBefore = await issueRow(x.t, x.issueId);
    const activityBefore = await activity(x);
    const { lease, replayed } = await claim(x, x.aliceAgent, {
      runUrl: "https://ci.example.com/1",
    });
    expect(replayed).toBe(false);
    expect(lease).toMatchObject({
      issueId: x.issueId,
      holder: {
        agentId: x.aliceAgent.agentId,
        agentName: "Alice builder",
        onBehalfOfMemberId: x.s.alice.memberId,
        runUrl: "https://ci.example.com/1",
      },
    });
    const holder = lease.holder!;
    expect(holder.expiresAt - holder.claimedAt).toBe(15 * MINUTE);

    const rows = await leaseRows(x.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      issueId: x.issueId,
      scopeKey: `team:${x.s.teamA}`,
      rev: 1,
      tokenHash: "hash-a",
    });
    expect(rows[0]!.expireJobId).toBeDefined();

    const ops = await leaseOps(x.t);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      kind: "create",
      rootKind: "issueLease",
      entityKind: "issueLease",
      rootId: rows[0]!.id,
      rootRev: 1,
      scopeKey: `team:${x.s.teamA}`,
      actor: { kind: "agent", id: x.aliceAgent.agentId },
      onBehalfOf: { kind: "member", id: x.s.alice.memberId },
    });
    expect(ops[0]!.patch).toMatchObject({
      issueId: x.issueId,
      holder: { agentName: "Alice builder" },
    });
    expect(JSON.stringify(ops[0]!.patch)).not.toContain("hash-a");
    expect(ops[0]!.patch).not.toHaveProperty("expireJobId");

    expect(await issueRow(x.t, x.issueId)).toEqual(issueBefore);
    expect(await activity(x)).toEqual(activityBefore);
  });

  it("refuses another agent while the holder is unexpired and succeeds after expiry", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    expect(await errorOf(() => claim(x, x.bobAgent, { tokenHash: "hash-b" }))).toMatchObject({
      code: "CONFLICT",
      reason: "leased",
    });
    expect(await leaseOps(x.t)).toHaveLength(1);

    vi.setSystemTime(Date.now() + 16 * MINUTE);
    const { lease } = await claim(x, x.bobAgent, { tokenHash: "hash-b" });
    expect(lease.holder).toMatchObject({ agentId: x.bobAgent.agentId, agentName: "Bob builder" });
    const rows = await leaseRows(x.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rev: 2, tokenHash: "hash-b" });
    const ops = await leaseOps(x.t);
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]!.rootRev).toBe(2);
    expect(ops[1]!.patch).toMatchObject({ holder: { agentId: x.bobAgent.agentId } });
    expect(Object.keys(ops[1]!.patch as object)).not.toContain("tokenHash");
    expect(await jobs(x.t, "pending")).toHaveLength(1);
  });

  it("lets the same token claim again (a retry) and replays the same operationId", async () => {
    const x = await setup();
    const operationId = newLogicalId();
    const first = await claim(x, x.aliceAgent, { operationId });
    const again = await claim(x, x.aliceAgent, { operationId });
    expect(again.replayed).toBe(true);
    expect(again.lease).toEqual(first.lease);
    expect(await leaseOps(x.t)).toHaveLength(1);

    const retry = await claim(x, x.aliceAgent, { operationId: newLogicalId() });
    expect(retry.replayed).toBe(false);
    expect(retry.lease.holder!.claimedAt).toBe(first.lease.holder!.claimedAt);
    expect(await leaseOps(x.t)).toHaveLength(2);
    expect(await jobs(x.t, "pending")).toHaveLength(1);

    // The id of a claim cannot be reused for another kind of operation.
    expect(await errorOf(() => release(x, x.aliceAgent, { operationId }))).toMatchObject({
      code: "CONFLICT",
    });
  });

  it("needs the lease scope and write access, and refuses an archived issue", async () => {
    const x = await setup();
    const readOnly = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ["read", "drafts:write"],
    });
    expect(await errorOf(() => claim(x, readOnly))).toMatchObject({ code: "FORBIDDEN" });

    const carolAgent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.carol.memberId,
    });
    // Carol is not in team A: her agent cannot even read the issue.
    expect(await errorOf(() => claim(x, carolAgent))).not.toBeNull();

    await x.olivia.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: x.issueId,
    });
    expect(await errorOf(() => claim(x, x.aliceAgent))).toMatchObject({
      code: "CONFLICT",
      reason: "archived",
    });
    expect(await leaseRows(x.t)).toHaveLength(0);
    expect(await leaseOps(x.t)).toHaveLength(0);
  });

  it("refuses an invalid ttl or runUrl before writing anything", async () => {
    const x = await setup();
    expect(await errorOf(() => claim(x, x.aliceAgent, { ttlMinutes: 61 }))).toMatchObject({
      code: "VALIDATION",
      field: "ttlMinutes",
    });
    expect(await errorOf(() => claim(x, x.aliceAgent, { runUrl: "javascript:1" }))).toMatchObject({
      code: "VALIDATION",
      field: "runUrl",
    });
    expect(await leaseRows(x.t)).toHaveLength(0);
  });
});

describe("renewLease and releaseAgentLease", () => {
  it("renew sets (not adds) the expiry, reschedules and writes one update, leaving the issue alone", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent, { ttlMinutes: 10 });
    const issueBefore = await issueRow(x.t, x.issueId);
    const activityBefore = await activity(x);
    const [rowBefore] = await leaseRows(x.t);

    vi.setSystemTime(Date.now() + 4 * MINUTE);
    const renewAt = Date.now();
    const { lease } = await renew(x, x.aliceAgent, {
      ttlMinutes: 5,
      runUrl: "https://ci.example.com/2",
    });
    expect(lease.holder!.expiresAt).toBe(renewAt + 5 * MINUTE);
    expect(lease.holder!.runUrl).toBe("https://ci.example.com/2");
    expect(lease.holder!.claimedAt).toBe(rowBefore!.holder!.claimedAt);

    const [row] = await leaseRows(x.t);
    expect(row).toMatchObject({ rev: 2, tokenHash: "hash-a" });
    expect(row!.expireJobId).not.toBe(rowBefore!.expireJobId);
    const ops = await leaseOps(x.t);
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]).toMatchObject({ rootRev: 2, rootId: row!.id });
    expect(await issueRow(x.t, x.issueId)).toEqual(issueBefore);
    expect(await activity(x)).toEqual(activityBefore);
    expect(await jobs(x.t, "pending")).toHaveLength(1);

    await renew(x, x.aliceAgent);
    expect(await jobs(x.t, "pending")).toHaveLength(1);
    expect(await jobs(x.t, "canceled")).toHaveLength(2);
  });

  it("refuses a wrong token and a renewal after expiry, writing nothing", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    const before = await leaseOps(x.t);
    expect(await errorOf(() => renew(x, x.aliceAgent, { tokenHash: "hash-z" }))).toMatchObject({
      code: "FORBIDDEN",
      reason: "token",
    });
    vi.setSystemTime(Date.now() + 16 * MINUTE);
    expect(await errorOf(() => renew(x, x.aliceAgent))).toMatchObject({
      code: "CONFLICT",
      reason: "expired",
    });
    expect(await leaseOps(x.t)).toEqual(before);
  });

  it("refuses a renewal once the delegator lost write access to the team", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const before = await leaseOps(x.t);
    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamA,
      memberId: x.s.alice.memberId,
    });
    expect(await errorOf(() => renew(x, x.aliceAgent))).not.toBeNull();
    expect(await leaseOps(x.t)).toEqual(before);
  });

  it("never replays another actor's operationId, and a release id is not a claim", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const renewId = newLogicalId();
    await renew(x, x.aliceAgent, { operationId: renewId });
    const stolen = await errorOf(() =>
      renew(x, x.bobAgent, { operationId: renewId, tokenHash: "hash-b" }),
    );
    expect(stolen).toMatchObject({ code: "CONFLICT" });

    const releaseId = newLogicalId();
    await release(x, x.aliceAgent, { operationId: releaseId });
    expect(await errorOf(() => claim(x, x.aliceAgent, { operationId: releaseId }))).toMatchObject({
      code: "CONFLICT",
    });
    expect(await errorOf(() => claim(x, x.bobAgent, { operationId: releaseId }))).toMatchObject({
      code: "CONFLICT",
    });
  });

  it("survives an expiry job that already finished when the lease changes", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    // Point the row at a job that already ran: cancelling it would throw on a real deployment.
    const rowId = await x.t.run(async (ctx) => {
      const row = (await ctx.db.query("issueLeases").first())!;
      await ctx.scheduler.cancel(row.expireJobId!);
      const finished = await ctx.scheduler.runAfter(0, internal.leases.expire, {
        leaseId: row._id,
        tokenHash: "nobody",
        expiresAt: 0,
      });
      await ctx.db.patch(row._id, { expireJobId: finished });
      return row._id;
    });
    await vi.advanceTimersByTimeAsync(10);
    await x.t.finishInProgressScheduledFunctions();
    expect(await jobs(x.t, "success")).toHaveLength(1);
    const renewed = await renew(x, x.aliceAgent);
    expect(renewed.lease.holder).toBeDefined();
    const jobId = await x.t.run(async (ctx) => (await ctx.db.get(rowId))!.expireJobId ?? null);
    expect(jobId).not.toBeNull();
    await release(x, x.aliceAgent);
  });

  it("replays a renewal with the same operationId without a second operation", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const operationId = newLogicalId();
    const first = await renew(x, x.aliceAgent, { operationId });
    const again = await renew(x, x.aliceAgent, { operationId });
    expect(again.replayed).toBe(true);
    expect(again.lease).toEqual(first.lease);
    expect(await leaseOps(x.t)).toHaveLength(2);
  });

  it("release clears the holder and secrets, cancels the job and writes one update", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const issueBefore = await issueRow(x.t, x.issueId);
    const activityBefore = await activity(x);
    expect(await errorOf(() => release(x, x.aliceAgent, { tokenHash: "hash-z" }))).toMatchObject({
      code: "FORBIDDEN",
      reason: "token",
    });

    const operationId = newLogicalId();
    const { lease } = await release(x, x.aliceAgent, { operationId });
    expect(lease.holder).toBeNull();
    const [row] = await leaseRows(x.t);
    expect(row).toMatchObject({ rev: 2 });
    expect(row!.holder).toBeUndefined();
    expect(row!.tokenHash).toBeUndefined();
    expect(row!.expireJobId).toBeUndefined();
    const ops = await leaseOps(x.t);
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]!.patch).toMatchObject({ holder: null });
    expect(await jobs(x.t, "pending")).toHaveLength(0);
    expect(await issueRow(x.t, x.issueId)).toEqual(issueBefore);
    expect(await activity(x)).toEqual(activityBefore);

    const again = await release(x, x.aliceAgent, { operationId });
    expect(again.replayed).toBe(true);
    expect(await leaseOps(x.t)).toHaveLength(2);
    expect(await errorOf(() => release(x, x.aliceAgent))).toMatchObject({
      code: "CONFLICT",
      reason: "not_held",
    });

    // The next claim reuses the row.
    await claim(x, x.bobAgent, { tokenHash: "hash-b" });
    expect(await leaseRows(x.t)).toHaveLength(1);
  });

  it("releases an expired but uncleared holder", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    vi.setSystemTime(Date.now() + 30 * MINUTE);
    const { lease } = await release(x, x.aliceAgent);
    expect(lease.holder).toBeNull();
  });

  it("never stores a raw token in an operation patch", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent, { tokenHash: "sha-of-the-token" });
    await renew(x, x.aliceAgent, { tokenHash: "sha-of-the-token" });
    await release(x, x.aliceAgent, { tokenHash: "sha-of-the-token" });
    expect(JSON.stringify(await leaseOps(x.t))).not.toContain("sha-of-the-token");
  });
});

describe("scheduled expiry", () => {
  it("clears an expired lease with one system update", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await leaseRows(x.t);
    expect(row!.holder).toBeUndefined();
    expect(row!.tokenHash).toBeUndefined();
    expect(row!.expireJobId).toBeUndefined();
    expect(row!.rev).toBe(2);
    const ops = await leaseOps(x.t);
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]).toMatchObject({
      actor: { kind: "system", id: "system" },
      source: "system",
      rootRev: 2,
      rootId: row!.id,
      patch: { holder: null },
    });
    expect(ops[1]!.onBehalfOf).toBeUndefined();
  });

  it("does nothing for a stale job after a renew or a release", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const { lease } = await claim(x, x.aliceAgent);
    const [claimed] = await leaseRows(x.t);
    const staleArgs = {
      leaseId: claimed!._id,
      tokenHash: "hash-a",
      expiresAt: lease.holder!.expiresAt,
    };

    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await renew(x, x.aliceAgent);
    await x.t.mutation(internal.leases.expire, staleArgs);
    expect((await leaseRows(x.t))[0]!.holder).toBeDefined();
    expect(await leaseOps(x.t)).toHaveLength(2);

    await release(x, x.aliceAgent);
    await x.t.mutation(internal.leases.expire, staleArgs);
    expect(await leaseOps(x.t)).toHaveLength(3);

    // A missing row is a no-op too.
    await x.t.run((ctx) => ctx.db.delete(claimed!._id));
    await x.t.mutation(internal.leases.expire, staleArgs);
    expect(await leaseOps(x.t)).toHaveLength(3);
  });
});

describe("force release (issues:releaseLease)", () => {
  const force = (who: { mutation: Function }, x: Setup, operationId = newLogicalId()) =>
    who.mutation(api.issues.releaseLease, { ...x.w, issueId: x.issueId, operationId }) as Promise<{
      released: boolean;
    }>;

  it("works for the team lead, an admin outside the team and the delegator", async () => {
    const x = await setup();
    await x.olivia.mutation(api.teams.setTeamMemberRole, {
      ...x.w,
      teamId: x.s.teamA,
      memberId: x.s.bob.memberId,
      role: "lead",
    });
    const cases = [
      ["lead", x.bob, x.s.bob.memberId],
      ["admin outside the team", x.carol, x.s.carol.memberId],
      ["delegator", x.alice, x.s.alice.memberId],
    ] as const;
    for (const [label, who, memberId] of cases) {
      await claim(x, x.aliceAgent);
      const issueBefore = await issueRow(x.t, x.issueId);
      const operationId = newLogicalId();
      expect(await force(who, x, operationId), label).toEqual({ released: true });
      expect(await force(who, x, operationId), label).toEqual({ released: true });
      const [row] = await leaseRows(x.t);
      expect(row!.holder).toBeUndefined();
      expect(row!.tokenHash).toBeUndefined();
      const ops = await leaseOps(x.t);
      const last = ops[ops.length - 1]!;
      expect(last).toMatchObject({
        kind: "update",
        actor: { kind: "member", id: memberId },
        patch: { holder: null },
      });
      expect(last.onBehalfOf).toBeUndefined();
      expect(await jobs(x.t, "pending")).toHaveLength(0);
      expect(await issueRow(x.t, x.issueId)).toEqual(issueBefore);
    }
    // No holder: a no-op for a manager.
    const opsBefore = await leaseOps(x.t);
    expect(await force(x.olivia, x)).toEqual({ released: false });
    expect(await leaseOps(x.t)).toEqual(opsBefore);
  });

  it("refuses a plain team member, and an agent Access", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const before = await leaseOps(x.t);
    expect(await errorOf(() => force(x.bob, x))).toMatchObject({ code: "FORBIDDEN" });
    expect(await leaseOps(x.t)).toEqual(before);
    expect((await leaseRows(x.t))[0]!.holder).toBeDefined();

    const outcome = await errorOf(() =>
      runAsAgent(x.t, x.aliceAgent.keyHash, (ctx) =>
        releaseLease(ctx, ctx.access, { issueId: x.issueId, operationId: newLogicalId() }),
      ),
    );
    expect(outcome).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
  });

  it("answers NOT_FOUND for an issue the caller cannot read", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const outsider = x.t.withIdentity(x.s.alice.identity);
    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamA,
      memberId: x.s.alice.memberId,
    });
    expect(await errorOf(() => force(outsider, x))).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("moveIssue and leases", () => {
  const move = (x: Setup) =>
    x.olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: x.issueId,
      toTeamId: x.s.teamB,
    });

  it("is refused while an unexpired holder exists", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    const opsBefore = await t_ops(x.t);
    expect(await errorOf(() => move(x))).toMatchObject({ code: "CONFLICT", reason: "leased" });
    expect(await t_ops(x.t)).toBe(opsBefore);
    expect((await issueRow(x.t, x.issueId))!.teamId).toBe(x.s.teamA);
  });

  it("works right after a release, archiving the empty row in the old scope", async () => {
    const x = await setup();
    await claim(x, x.aliceAgent);
    await release(x, x.aliceAgent);
    await move(x);
    const [row] = await leaseRows(x.t);
    expect(row!.archivedAt).toBeDefined();
    expect(row!.scopeKey).toBe(`team:${x.s.teamA}`);
    expect(row!.rev).toBe(3);
    const ops = await leaseOps(x.t);
    const last = ops[ops.length - 1]!;
    expect(last).toMatchObject({ kind: "archive", scopeKey: `team:${x.s.teamA}`, rootRev: 3 });
    const enter = (await x.t.run((ctx) => ctx.db.query("operations").collect())).find(
      (op) => op.kind === "enter",
    )!;
    expect((enter.patch as { move: Record<string, unknown> }).move.lease).toBeUndefined();
  });

  it("works after an expiry, clears the stale holder and says so in the move summary", async () => {
    vi.useFakeTimers();
    const x = await setup();
    await claim(x, x.aliceAgent);
    vi.setSystemTime(Date.now() + 16 * MINUTE);
    await move(x);
    expect((await issueRow(x.t, x.issueId))!.teamId).toBe(x.s.teamB);
    const [row] = await leaseRows(x.t);
    expect(row).toMatchObject({ rev: 2 });
    expect(row!.archivedAt).toBeDefined();
    expect(row!.holder).toBeUndefined();
    expect(row!.tokenHash).toBeUndefined();
    expect(await jobs(x.t, "pending")).toHaveLength(0);
    const enter = (await x.t.run((ctx) => ctx.db.query("operations").collect())).find(
      (op) => op.kind === "enter",
    )!;
    expect(enter.patch).toMatchObject({ move: { lease: { expired: true } } });
    expect(JSON.stringify(enter.patch)).not.toContain("hash-a");
    const archive = (await leaseOps(x.t)).find((op) => op.kind === "archive")!;
    expect(archive).toMatchObject({ scopeKey: `team:${x.s.teamA}`, rootId: row!.id, rootRev: 2 });

    // A later claim, in the new scope, inserts a fresh row.
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: x.s.alice.memberId,
    });
    await claim(x, x.aliceAgent, { tokenHash: "hash-new" });
    const rows = await leaseRows(x.t);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.archivedAt === undefined)).toMatchObject({
      scopeKey: `team:${x.s.teamB}`,
    });
  });
});

const t_ops = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);

describe("the feed", () => {
  it("carries the holder and never tokenHash or expireJobId", async () => {
    const x = await feedSetup();
    const { t, s } = x;
    const issueId = await x.issue(x.olivia, s.teamA, { title: "Leased" });
    const agent = await seedAgent(t, { workspaceId: s.workspaceId, memberId: s.alice.memberId });
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, issueId),
        operationId: newLogicalId(),
        tokenHash: "secret-hash-xyz",
      }),
    );
    const team = await x.bootstrapAll(x.as(s.alice), `team:${s.teamA}`);
    const leases = team.rows.filter((entry) => entry.table === "issueLeases");
    expect(leases).toHaveLength(1);
    expect(leases[0]!.row).toMatchObject({ issueId, holder: { agentId: agent.agentId } });
    expect(leases[0]!.row).not.toHaveProperty("tokenHash");
    expect(leases[0]!.row).not.toHaveProperty("expireJobId");

    const reconcile = (await x.pull(x.as(s.alice), 1, {})) as unknown as {
      accessVersion: number;
      scopes: string[];
    };
    const cursors = Object.fromEntries(reconcile.scopes.map((scope) => [scope, 0]));
    const pulled = await x.pull(x.as(s.alice), reconcile.accessVersion, cursors);
    expect(JSON.stringify(pulled)).toContain('"rootKind":"issueLease"');
    expect(JSON.stringify(pulled)).not.toContain("secret-hash-xyz");
    expect(JSON.stringify(team.rows)).not.toContain("secret-hash-xyz");
  });

  it("strips the server-only fields from a lease operation patch, whatever wrote it", async () => {
    const x = await feedSetup();
    const { t, s } = x;
    const issueId = await x.issue(x.olivia, s.teamA, { title: "Leased" });
    const agent = await seedAgent(t, { workspaceId: s.workspaceId, memberId: s.alice.memberId });
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, issueId),
        operationId: newLogicalId(),
        tokenHash: "hash-for-op",
      }),
    );
    await t.run(async (ctx) => {
      const op = (await ctx.db.query("operations").collect()).find(
        (row) => row.entityKind === "issueLease",
      )!;
      await ctx.db.patch(op._id, {
        patch: { ...(op.patch as object), tokenHash: "leaked-hash", expireJobId: "leaked-job" },
      });
    });
    const reconcile = (await x.pull(x.as(s.alice), 1, {})) as unknown as {
      accessVersion: number;
      scopes: string[];
    };
    const cursors = Object.fromEntries(reconcile.scopes.map((scope) => [scope, 0]));
    const pulled = JSON.stringify(await x.pull(x.as(s.alice), reconcile.accessVersion, cursors));
    expect(pulled).toContain('"rootKind":"issueLease"');
    expect(pulled).not.toContain("leaked-hash");
    expect(pulled).not.toContain("leaked-job");
  });
});
