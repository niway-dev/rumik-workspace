import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  QUOTA_ALERT_THRESHOLDS,
  alertLevelFor,
  quotaTierFor,
  usageDegradationEnforced,
} from "../convex/lib/usagePolicy";
import { seedAgent } from "./agentHelpers";
import { feedSetup } from "./feed";
import { newTest, seedWorkspace, testId, type TestConvex } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Json = Record<string, any>;

async function call(t: TestConvex, name: string, key: string, body?: unknown) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { response, status: response.status, json: (text === "" ? {} : JSON.parse(text)) as Json };
}

/** A db that fails the test on any access: proves a code path touches no table. */
const forbiddenDb = new Proxy(
  {},
  {
    get() {
      throw new Error("the database must not be touched");
    },
  },
) as never;

async function setup(tier?: "normal" | "soft_cap" | "hard_cap") {
  const t = newTest();
  const s = await seedWorkspace(t);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    scopes: ["read", "drafts:write", "publish", "lease"],
  });
  if (tier !== undefined) {
    await t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: s.workspaceId,
      tier,
      budgetUsedPct: tier === "normal" ? 10 : 100,
    });
  }
  const olivia = t.withIdentity(s.olivia.identity);
  const issueId = newLogicalId();
  await olivia.mutation(api.issues.createIssue, {
    workspaceId: s.workspaceId,
    operationId: newLogicalId(),
    issueId,
    teamId: s.teamA,
    title: "Leased work",
  });
  const issueKey = await t.run(async (ctx) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", issueId))
      .first();
    return `RMK-${row!.number}`;
  });
  /** A write the model refuses (no lease is held: 409) once it gets past the quota gate. */
  const release = (key = agent.key) =>
    call(t, "leases.release", key, {
      key: issueKey,
      operationId: newLogicalId(),
      leaseToken: "x".repeat(40),
    });
  return { t, s, agent, release };
}

describe("AC21: usagePolicy is strictly opt-in", () => {
  it('is enforced only when USAGE_DEGRADATION_ENFORCED is exactly "true"', () => {
    expect(usageDegradationEnforced({})).toBe(false);
    for (const value of ["", "false", "TRUE", "1", "yes", " true"]) {
      expect(usageDegradationEnforced({ USAGE_DEGRADATION_ENFORCED: value }), value).toBe(false);
    }
    expect(usageDegradationEnforced({ USAGE_DEGRADATION_ENFORCED: "true" })).toBe(true);
  });

  it("answers normal without any database read or write when unset", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "");
    expect(await quotaTierFor(forbiddenDb, testId(1))).toBe("normal");
  });

  it("ignores a hard_cap row entirely when unset: the write reaches the model", async () => {
    const x = await setup("hard_cap");
    expect((await x.release()).status).toBe(409);
    // The 61st write is still the normal bucket's decision.
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 59; i += 1) expect((await x.release()).status).toBe(409);
    const limited = await x.release();
    expect(limited.status).toBe(429);
    expect(limited.json.error.data?.reason).toBeUndefined();
  });

  it("reads a missing row as normal when enforced", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const x = await setup();
    expect(await x.t.run((ctx) => quotaTierFor(ctx.db as never, x.s.workspaceId))).toBe("normal");
    expect((await x.release()).status).toBe(409);
  });
});

describe("AC22: workspaceQuotas", () => {
  it("defaults to the 75/90/100 thresholds and upserts one row per workspace", async () => {
    const x = await setup("soft_cap");
    expect(QUOTA_ALERT_THRESHOLDS).toEqual([75, 90, 100]);
    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      tier: "hard_cap",
      budgetUsedPct: 130,
    });
    const rows = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      workspaceId: x.s.workspaceId,
      tier: "hard_cap",
      budgetUsedPct: 130,
      alertThresholds: [75, 90, 100],
    });
  });

  it("refuses a tier that is not normal, soft_cap or hard_cap", async () => {
    const x = await setup();
    await expect(
      x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
        workspaceId: x.s.workspaceId,
        tier: "paused" as never,
      }),
    ).rejects.toThrow();
  });

  it("is serverOnly: a member cannot read the table, and reads of the summary write nothing", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const x = await setup("soft_cap");
    const before = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    const alice = x.t.withIdentity(x.s.alice.identity);
    const summary = await alice.query(api.workspaceQuotas.getWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
    });
    expect(summary).toMatchObject({ tier: "soft_cap", enforced: true, alertLevel: 100 });
    expect(await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect())).toEqual(before);
  });

  it("reports normal and not enforced when the deployment is not opted in", async () => {
    const x = await setup("hard_cap");
    const alice = x.t.withIdentity(x.s.alice.identity);
    expect(
      await alice.query(api.workspaceQuotas.getWorkspaceQuota, { workspaceId: x.s.workspaceId }),
    ).toMatchObject({ tier: "normal", enforced: false });
  });

  it("maps a used percentage to the highest alert level reached", () => {
    expect(alertLevelFor(undefined)).toBe(0);
    expect(alertLevelFor(74.9)).toBe(0);
    expect(alertLevelFor(75)).toBe(75);
    expect(alertLevelFor(89)).toBe(75);
    expect(alertLevelFor(90)).toBe(90);
    expect(alertLevelFor(100)).toBe(100);
    expect(alertLevelFor(250)).toBe(100);
  });
});

describe("AC23: the agent write ladder", () => {
  it("tightens to 10 writes a minute at soft_cap with 429, Retry-After and reason quota", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup("soft_cap");
    for (let i = 0; i < 10; i += 1) {
      expect((await x.release()).status, `write ${i + 1}`).toBe(409);
    }
    const limited = await x.release();
    expect(limited.status).toBe(429);
    expect(Number(limited.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(limited.json.error.code).toBe("RATE_LIMITED");
    expect(limited.json.error.data).toEqual({ reason: "quota" });
  });

  it("keeps the normal 60 a minute below soft_cap", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup("normal");
    for (let i = 0; i < 60; i += 1) expect((await x.release()).status).toBe(409);
    const limited = await x.release();
    expect(limited.status).toBe(429);
    expect(limited.json.error.data?.reason).toBeUndefined();
  });

  it("refuses every agent write at hard_cap with QUOTA_EXCEEDED and actionable copy", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const x = await setup("hard_cap");
    const writes: [string, unknown][] = [
      ["issues.create", { operationId: newLogicalId(), issueId: newLogicalId(), title: "x" }],
      ["drafts.create", {}],
      ["drafts.publish", {}],
      ["leases.renew", {}],
      ["docs.create", {}],
    ];
    for (const [name, body] of writes) {
      const result = await call(x.t, name, x.agent.key, body);
      expect(result.status, name).toBe(403);
      expect(result.json.error.code, name).toBe("QUOTA_EXCEEDED");
      expect(result.json.error.message, name).toMatch(
        /Reading, exporting and managing agent keys still work/,
      );
    }
    expect((await x.release()).json.error.code).toBe("QUOTA_EXCEEDED");
  });

  it("still lets the agent read at hard_cap, and only the capped workspace is affected", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const x = await setup("hard_cap");
    expect((await call(x.t, "agent.whoami", x.agent.key)).status).toBe(200);
    expect((await call(x.t, "statuses.list", x.agent.key, { teamKey: "TMA" })).status).toBe(200);
    // Another workspace's tier never leaks across.
    await x.t.run(async (ctx) => {
      expect(await quotaTierFor(ctx.db as never, testId(999))).toBe("normal");
    });
  });
});

describe("AC24: always-open invariant at hard_cap", () => {
  it("serves every human read and write, the governance mutations and the feed", async () => {
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    const agent = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });
    const issueId = await x.issue(olivia, s.teamA);

    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: s.workspaceId,
      tier: "hard_cap",
      budgetUsedPct: 140,
    });

    // The feed.
    const heads = await x.heads(olivia);
    const pull = await x.pull(olivia, heads.accessVersion, {});
    expect(pull.kind).toBe("ok");
    const boot = await x.bootstrapAll(olivia, `team:${s.teamA}`);
    expect(boot.rows.length).toBeGreaterThan(0);
    expect(await x.fetchRoot(olivia, "issue", issueId)).toBeTruthy();

    // Human reads.
    expect(await olivia.query(api.issues.listTeamIssues, { ...w, teamId: s.teamA })).toBeTruthy();
    expect(
      await olivia.query(api.bodies.getBody, { ...w, rootKind: "issue", rootId: issueId }),
    ).toBeNull();
    expect(
      await olivia.query(api.comments.listComments, { ...w, rootKind: "issue", rootId: issueId }),
    ).toBeTruthy();
    expect(
      await olivia.query(api.docs.listDocs, { ...w, scopeKey: "ws", folderId: null }),
    ).toBeTruthy();

    // Human writes are not degraded either.
    await x.issue(olivia, s.teamA, { title: "Still creatable at the cap" });
    await olivia.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body: "a human comment",
    });

    // Governance and recovery: revoking a runaway key, renaming the workspace, reading quotas.
    await olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed at the cap" });
    await as(s.alice).mutation(api.agents.revokeAgentKey, {
      ...w,
      agentId: agent.agentId,
      keyId: agent.keyId,
    });
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceQuota, w)).toMatchObject({
      tier: "hard_cap",
    });
    // Raising the cap again is a plain internal mutation: nothing gates it.
    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: s.workspaceId,
      tier: "normal",
    });
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceQuota, w)).toMatchObject({
      tier: "normal",
    });
  });

  it("states the whole row: recovering to normal clears a stale percentage, a capped tier is level 100", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const w = { workspaceId: s.workspaceId };
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    const set = (args: { tier: "normal" | "soft_cap" | "hard_cap"; budgetUsedPct?: number }) =>
      t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
        workspaceId: s.workspaceId,
        ...args,
      });
    await set({ tier: "hard_cap", budgetUsedPct: 140 });
    await set({ tier: "normal" });
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceQuota, w)).toMatchObject({
      tier: "normal",
      budgetUsedPct: null,
      alertLevel: 0,
    });
    // A capped tier set without a figure still explains itself on the screen.
    await set({ tier: "soft_cap" });
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceQuota, w)).toMatchObject({
      tier: "soft_cap",
      alertLevel: 100,
    });
  });

  it("refuses a percentage or thresholds the alert levels cannot express", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const set = (args: { budgetUsedPct?: number; alertThresholds?: number[] }) =>
      t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
        workspaceId: s.workspaceId,
        tier: "normal",
        ...args,
      });
    await expect(set({ budgetUsedPct: -5 })).rejects.toThrow();
    await expect(set({ budgetUsedPct: Number.NaN })).rejects.toThrow();
    await expect(set({ alertThresholds: [50, 80, 100] })).rejects.toThrow();
    await expect(set({ alertThresholds: [75, 90, 100] })).resolves.toBeNull();
  });

  it("is structural: only the agent write gate and the quota module import usagePolicy", () => {
    const sources = import.meta.glob("../convex/**/*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const importers = Object.entries(sources)
      .filter(
        ([path, source]) =>
          /from\s+["'][./]*(?:lib\/)?usagePolicy["']/.test(source) &&
          !path.endsWith("/usagePolicy.ts"),
      )
      .map(([path]) => path.replace("../convex/", ""))
      .sort();
    expect(importers).toEqual(["agentAuth.ts", "workspaceQuotas.ts"]);
  });
});
