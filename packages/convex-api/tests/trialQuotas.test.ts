import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { statusForCode } from "../convex/lib/agentTransport";
import { errorData, errorMessage } from "../convex/lib/errors";
import {
  assertUnderTrialCap,
  DEFAULT_TRIAL_LIMITS,
  trialLimitsFromEnv,
} from "../convex/lib/trialQuotas";
import { identityFor, newTest, seedWorkspace } from "./helpers";

const code = (c: string) => ({ data: { code: c } });

afterEach(() => {
  vi.unstubAllEnvs();
});

const trialOn = (overrides: Record<string, string> = {}) => {
  vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
  for (const [name, value] of Object.entries(overrides)) vi.stubEnv(name, value);
};

describe("trialLimitsFromEnv", () => {
  it("is uncapped unless TRIAL_SANDBOX_MODE is exactly true", () => {
    expect(trialLimitsFromEnv({})).toBeNull();
    for (const value of ["", "TRUE", "True", "1", "yes", " true", "false"]) {
      expect(trialLimitsFromEnv({ TRIAL_SANDBOX_MODE: value })).toBeNull();
    }
  });

  it("uses the documented defaults in trial mode", () => {
    expect(trialLimitsFromEnv({ TRIAL_SANDBOX_MODE: "true" })).toEqual({
      maxWorkspaces: 1,
      maxMembersPerWorkspace: null,
      maxTeamsPerWorkspace: 2,
      maxIssuesPerWorkspace: 500,
      maxDocsPerWorkspace: 50,
      allowAgentKeys: false,
    });
  });

  it("accepts positive integer overrides and an explicit agent-key opt-in", () => {
    expect(
      trialLimitsFromEnv({
        TRIAL_SANDBOX_MODE: "true",
        TRIAL_MAX_WORKSPACES: "2",
        TRIAL_MAX_MEMBERS_PER_WORKSPACE: " 10 ",
        TRIAL_MAX_TEAMS_PER_WORKSPACE: "4",
        TRIAL_MAX_ISSUES_PER_WORKSPACE: "20",
        TRIAL_MAX_DOCS_PER_WORKSPACE: "5",
        TRIAL_ALLOW_AGENT_KEYS: "true",
      }),
    ).toEqual({
      maxWorkspaces: 2,
      maxMembersPerWorkspace: 10,
      maxTeamsPerWorkspace: 4,
      maxIssuesPerWorkspace: 20,
      maxDocsPerWorkspace: 5,
      allowAgentKeys: true,
    });
  });

  it("fails closed: a malformed override keeps the default cap, never lifts it", () => {
    for (const bad of ["0", "-1", "1.5", "abc", "", "1e9", "99999999999999999999"]) {
      const limits = trialLimitsFromEnv({
        TRIAL_SANDBOX_MODE: "true",
        TRIAL_MAX_ISSUES_PER_WORKSPACE: bad,
        TRIAL_ALLOW_AGENT_KEYS: bad,
      });
      expect(limits?.maxIssuesPerWorkspace).toBe(DEFAULT_TRIAL_LIMITS.maxIssuesPerWorkspace);
      expect(limits?.allowAgentKeys).toBe(false);
    }
  });
});

describe("the member cap of a trial", () => {
  const cap = (value: string) =>
    trialLimitsFromEnv({
      TRIAL_SANDBOX_MODE: "true",
      TRIAL_MAX_MEMBERS_PER_WORKSPACE: value,
    })?.maxMembersPerWorkspace;

  it("is off when unset or unlimited, and a typo still caps", () => {
    for (const none of ["", " ", "unlimited"]) expect(cap(none)).toBeNull();
    for (const bad of ["0", "-1", "1.5", "Unlimited", "1e9"]) expect(cap(bad)).toBe(3);
  });
});

describe("assertUnderTrialCap", () => {
  it("allows below the cap and throws TRIAL_LIMIT_REACHED at it, with the resource and limit", () => {
    expect(() => assertUnderTrialCap("issues", 499, 500)).not.toThrow();
    let thrown: unknown;
    try {
      assertUnderTrialCap("workspaces", 1, 1);
    } catch (error) {
      thrown = error;
    }
    expect(errorData(thrown)).toMatchObject({
      code: "TRIAL_LIMIT_REACHED",
      resource: "workspaces",
      limit: 1,
    });
    expect(errorMessage(thrown)).toMatch(/Your plan allows.*1 workspace\b/i);
    expect(errorMessage(thrown)).not.toMatch(/own Rumik server/i);
    expect(statusForCode("TRIAL_LIMIT_REACHED")).toBe(403);
  });
});

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const createIssue = (extra: Record<string, unknown> = {}) =>
    olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "An issue",
      ...extra,
    });
  const createDoc = (extra: Record<string, unknown> = {}) =>
    olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId: newLogicalId(),
      scopeKey: `team:${s.teamA}`,
      title: "A doc",
      ...extra,
    });
  const invite = (email: string) =>
    olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email,
      role: "member",
      teamIds: [],
    });
  const secondWorkspace = (as = olivia) =>
    as.mutation(api.workspaces.createWorkspace, {
      name: "Second",
      slug: `second-${newLogicalId().slice(-6)}`,
      issuePrefix: "SEC",
      timezone: "UTC",
      displayName: "Olivia",
      firstTeam: { name: "T", key: "TT" },
    });
  return { t, s, w, olivia, createIssue, createDoc, invite, secondWorkspace };
}

describe("uncapped deployment (TRIAL_SANDBOX_MODE unset)", () => {
  it("applies no cap to workspaces, members, issues, docs or agent keys", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_MAX_ISSUES_PER_WORKSPACE", "1");
    vi.stubEnv("TRIAL_MAX_DOCS_PER_WORKSPACE", "1");

    await x.secondWorkspace();
    await x.invite("dave@example.com"); // the seed already holds 4 members, over the trial default of 3
    await x.createIssue();
    await x.createIssue();
    await x.createDoc();
    await x.createDoc();
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Bot" });
    await x.olivia.mutation(api.agents.mintAgentKey, { ...x.w, agentId, scopes: ["read"] });
  });

  it("reactivates a suspended member past the default member cap", async () => {
    const x = await setup(); // 4 active members, over the trial default of 3
    await x.olivia.mutation(api.members.suspendMember, { ...x.w, memberId: x.s.alice.memberId });
    await x.olivia.mutation(api.members.reactivateMember, { ...x.w, memberId: x.s.alice.memberId });
  });
});

describe("trial sandbox (TRIAL_SANDBOX_MODE=true)", () => {
  it("refuses a team past the cap, and an operator can raise it for one workspace", async () => {
    const x = await setup(); // the seeded workspace already has two teams
    const createTeam = (name: string, key: string) =>
      x.olivia.mutation(api.teams.createTeam, { ...x.w, name, key });
    await createTeam("Uncapped", "UNC");
    trialOn({ TRIAL_MAX_TEAMS_PER_WORKSPACE: "3" });
    await expect(createTeam("Fourth", "FOUR")).rejects.toMatchObject({
      data: { code: "TRIAL_LIMIT_REACHED", resource: "teams", limit: 3 },
    });
    await x.t.mutation(internal.workspaces.setWorkspaceQuota, { ...x.w, maxTeams: 4 });
    await createTeam("Fourth", "FOUR");
    await expect(createTeam("Fifth", "FIVE")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("allows one workspace per person and refuses the second", async () => {
    const x = await setup(); // Olivia already owns the seeded workspace
    trialOn();
    await expect(x.secondWorkspace()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    // Another person still gets their own first workspace.
    await x.secondWorkspace(x.t.withIdentity(identityFor("erin@example.com")));
    expect(await x.t.run(async (ctx) => (await ctx.db.query("workspaces").collect()).length)).toBe(
      2,
    );
  });

  it("caps issues per workspace but lets an idempotent retry through", async () => {
    const x = await setup();
    trialOn({ TRIAL_MAX_ISSUES_PER_WORKSPACE: "2" });
    const first = { operationId: newLogicalId(), issueId: newLogicalId() };
    await x.createIssue(first);
    await x.createIssue();
    await expect(x.createIssue()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    // The replay of an operation that already succeeded is not a new issue.
    await expect(x.createIssue(first)).resolves.toMatchObject({ number: 1 });
    expect(await x.t.run(async (ctx) => (await ctx.db.query("issues").collect()).length)).toBe(2);
  });

  it("caps docs per workspace", async () => {
    const x = await setup();
    trialOn({ TRIAL_MAX_DOCS_PER_WORKSPACE: "1" });
    await x.createDoc();
    await expect(x.createDoc()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("lets a trial workspace invite past the old cap of 3, unless the operator caps it", async () => {
    const x = await setup(); // 4 active members
    trialOn();
    await expect(x.invite("dave@example.com")).resolves.toBeDefined();
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceQuotas", {
        ...x.w,
        tier: "normal",
        budgetUsedPct: 0,
        maxMembers: 5,
        updatedAt: Date.now(),
      } as never),
    );
    await expect(x.invite("erin@example.com")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("refuses an invitation when active members and pending invitations fill the cap", async () => {
    const x = await setup(); // 4 active members
    trialOn({ TRIAL_MAX_MEMBERS_PER_WORKSPACE: "6" });
    await x.invite("dave@example.com");
    await x.invite("erin@example.com");
    await expect(x.invite("frank@example.com")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    // Re-inviting a pending email replaces its invitation instead of counting it twice.
    await expect(x.invite("dave@example.com")).resolves.toMatchObject({
      token: expect.any(String),
    });
  });

  it("refuses to accept an invitation once the workspace is full", async () => {
    const x = await setup();
    trialOn({ TRIAL_MAX_MEMBERS_PER_WORKSPACE: "6" });
    const dave = await x.invite("dave@example.com");
    const erin = await x.invite("erin@example.com");
    vi.stubEnv("TRIAL_MAX_MEMBERS_PER_WORKSPACE", "5"); // 4 active: one seat left
    await x.t
      .withIdentity(identityFor("dave@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: dave.token });
    await expect(
      x.t
        .withIdentity(identityFor("erin@example.com"))
        .mutation(api.invitations.acceptInvitation, { token: erin.token }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("refuses to reactivate a suspended member when the workspace is at the cap", async () => {
    const x = await setup(); // 4 active members
    await x.olivia.mutation(api.members.suspendMember, { ...x.w, memberId: x.s.alice.memberId });
    trialOn({ TRIAL_MAX_MEMBERS_PER_WORKSPACE: "3" }); // 3 active: reactivating would make 4
    await expect(
      x.olivia.mutation(api.members.reactivateMember, { ...x.w, memberId: x.s.alice.memberId }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    const status = await x.t.run(
      async (ctx) =>
        (await ctx.db.query("members").collect()).find((m) => m.id === x.s.alice.memberId)?.status,
    );
    expect(status).toBe("suspended");
  });

  it("reactivates a suspended member while the workspace is under the cap", async () => {
    const x = await setup();
    await x.olivia.mutation(api.members.suspendMember, { ...x.w, memberId: x.s.alice.memberId });
    trialOn({ TRIAL_MAX_MEMBERS_PER_WORKSPACE: "4" }); // 3 active: one seat free
    await x.olivia.mutation(api.members.reactivateMember, { ...x.w, memberId: x.s.alice.memberId });
  });

  it("refuses agents and agent keys unless explicitly allowed", async () => {
    const x = await setup();
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Bot" });
    trialOn();
    await expect(
      x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Bot 2" }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await expect(
      x.olivia.mutation(api.agents.mintAgentKey, { ...x.w, agentId, scopes: ["read"] }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    vi.stubEnv("TRIAL_ALLOW_AGENT_KEYS", "true");
    await x.olivia.mutation(api.agents.mintAgentKey, { ...x.w, agentId, scopes: ["read"] });
  });
});

describe("per-workspace quota overrides (workspaceQuotas)", () => {
  it("overrides agent keys, members, issues, and docs for one workspace while keeping others capped", async () => {
    const x = await setup(); // Olivia's workspace "rumik" (4 active members)
    const erin = x.t.withIdentity(identityFor("erin@example.com"));
    const other = await erin.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other-ws",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Erin",
      firstTeam: { name: "Core", key: "COR" },
    });
    const otherTeamId = await x.t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", other.workspaceId).eq("key", "COR"))
        .first();
      return team!.id;
    });

    trialOn({
      TRIAL_MAX_MEMBERS_PER_WORKSPACE: "4",
      TRIAL_MAX_ISSUES_PER_WORKSPACE: "1",
      TRIAL_MAX_DOCS_PER_WORKSPACE: "1",
    });

    // Global defaults block agent keys and cap issues/docs/members on both workspaces.
    await expect(
      x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Blocked" }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await expect(x.invite("dave@example.com")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    // Grant per-workspace overrides to "rumik" by slug (operator internalMutation).
    const applied = await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceSlug: "rumik",
      maxMembers: 6,
      maxIssues: 3,
      maxDocs: 2,
      allowAgentKeys: true,
      note: "early access dev team",
    });
    expect(applied).toMatchObject({
      workspaceId: x.s.workspaceId,
      maxMembers: 6,
      maxIssues: 3,
      maxDocs: 2,
      allowAgentKeys: true,
      note: "early access dev team",
    });

    // Overridden workspace can create agents, mint keys, invite & accept members, and create up to its raised caps.
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Bot" });
    await x.olivia.mutation(api.agents.mintAgentKey, { ...x.w, agentId, scopes: ["read"] });

    const inv = await x.invite("dave@example.com");
    await x.t
      .withIdentity(identityFor("dave@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: inv.token });
    // Reactivating a suspended member also respects the override (5 active -> suspend -> 4 active -> reactivate -> 5 <= 6).
    await x.olivia.mutation(api.members.suspendMember, { ...x.w, memberId: x.s.alice.memberId });
    await x.olivia.mutation(api.members.reactivateMember, { ...x.w, memberId: x.s.alice.memberId });

    await x.createIssue();
    await x.createIssue();
    await x.createIssue();
    await expect(x.createIssue()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    await x.createDoc();
    await x.createDoc();
    await expect(x.createDoc()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    // The other workspace remains safely capped by global defaults.
    await expect(
      erin.mutation(api.agents.createAgent, { workspaceId: other.workspaceId, name: "No" }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await erin.mutation(api.issues.createIssue, {
      workspaceId: other.workspaceId,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: otherTeamId,
      title: "First",
    });
    await expect(
      erin.mutation(api.issues.createIssue, {
        workspaceId: other.workspaceId,
        operationId: newLogicalId(),
        issueId: newLogicalId(),
        teamId: otherTeamId,
        title: "Second",
      }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("supports partial updates, clearing single fields with null, and clearWorkspaceQuota", async () => {
    const x = await setup();
    trialOn({ TRIAL_MAX_ISSUES_PER_WORKSPACE: "1" });

    await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      maxIssues: 5,
      allowAgentKeys: true,
    });
    // Partial update keeps maxIssues intact while turning off allowAgentKeys override.
    const updated = await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      allowAgentKeys: null,
    });
    expect(updated).toMatchObject({ workspaceId: x.s.workspaceId, maxIssues: 5 });
    expect(updated?.allowAgentKeys).toBeUndefined();

    // Agent keys are back to global default (blocked), while issues still use override (5).
    await expect(
      x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Blocked" }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await x.createIssue();
    await x.createIssue();

    // Clearing the whole override deletes the row and restores global cap (1).
    const cleared = await x.t.mutation(internal.workspaces.clearWorkspaceQuota, {
      workspaceSlug: "rumik",
    });
    expect(cleared).toEqual({ workspaceId: x.s.workspaceId, cleared: true });
    await expect(x.createIssue()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    // Second clear is idempotent.
    expect(
      await x.t.mutation(internal.workspaces.clearWorkspaceQuota, {
        workspaceId: x.s.workspaceId,
      }),
    ).toEqual({ workspaceId: x.s.workspaceId, cleared: false });
  });

  it("removes the workspaceQuotas row when all override fields are cleared with null", async () => {
    const x = await setup();
    await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      allowAgentKeys: true,
    });
    const cleared = await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      allowAgentKeys: null,
    });
    expect(cleared).toBeNull();
    const rows = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(rows).toEqual([]);
  });

  it("preserves usage tier and storage plan when setting or clearing trial overrides, and vice versa", async () => {
    const x = await setup();
    vi.stubEnv("USAGE_DEGRADATION_ENFORCED", "true");
    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      tier: "soft_cap",
      budgetUsedPct: 85,
    });
    await x.t.mutation(internal.workspaceQuotas.setWorkspacePlan, {
      workspaceId: x.s.workspaceId,
      plan: "pro",
    });

    await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      maxIssues: 5000,
      allowAgentKeys: true,
    });
    // Updating the degradation tier keeps both the storage plan and trial overrides.
    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      tier: "normal",
    });
    const [afterTier] = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(afterTier).toMatchObject({
      workspaceId: x.s.workspaceId,
      tier: "normal",
      plan: "pro",
      maxIssues: 5000,
      allowAgentKeys: true,
    });

    // Clearing trial overrides strips only trial fields and preserves tier + plan.
    const cleared = await x.t.mutation(internal.workspaces.clearWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
    });
    expect(cleared).toEqual({ workspaceId: x.s.workspaceId, cleared: true });
    const [afterClear] = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(afterClear).toMatchObject({
      workspaceId: x.s.workspaceId,
      tier: "normal",
      plan: "pro",
    });
    expect(afterClear?.maxIssues).toBeUndefined();
    expect(afterClear?.allowAgentKeys).toBeUndefined();

    // A second clear when only tier + plan remain reports cleared: false.
    expect(
      await x.t.mutation(internal.workspaces.clearWorkspaceQuota, {
        workspaceId: x.s.workspaceId,
      }),
    ).toEqual({ workspaceId: x.s.workspaceId, cleared: false });
  });

  it("validates workspace target and positive integer bounds fail-closed", async () => {
    const x = await setup();
    await expect(
      x.t.mutation(internal.workspaces.setWorkspaceQuota, { allowAgentKeys: true }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      x.t.mutation(internal.workspaces.setWorkspaceQuota, {
        workspaceSlug: "does-not-exist",
        allowAgentKeys: true,
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        x.t.mutation(internal.workspaces.setWorkspaceQuota, {
          workspaceId: x.s.workspaceId,
          maxIssues: bad,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
  });

  it("fails closed if a stored workspaceQuotas row holds a non-positive cap", async () => {
    const x = await setup();
    trialOn({ TRIAL_MAX_ISSUES_PER_WORKSPACE: "1" });
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceQuotas", {
        workspaceId: x.s.workspaceId,
        maxIssues: 0,
        updatedAt: Date.now(),
      }),
    );
    await x.createIssue();
    await expect(x.createIssue()).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
  });

  it("denies workspaceQuotas reads and writes through the policy-wrapped ctx.db (serverOnly)", async () => {
    const x = await setup();
    await x.t.mutation(internal.workspaces.setWorkspaceQuota, {
      workspaceId: x.s.workspaceId,
      allowAgentKeys: true,
    });
    const { buildGuardedCtx } = await import("../convex/lib/guard");
    await x.t.run(async (ctx) => {
      const guarded = await buildGuardedCtx(
        ctx,
        {
          tokenIdentifier: x.s.olivia.identity.tokenIdentifier,
          email: x.s.olivia.identity.email,
          name: null,
        },
        x.s.workspaceId,
      );
      expect(await guarded.db.query("workspaceQuotas").collect()).toEqual([]);
      await expect(
        guarded.db.insert("workspaceQuotas", {
          workspaceId: x.s.workspaceId,
          allowAgentKeys: true,
          updatedAt: Date.now(),
        }),
      ).rejects.toThrow();
    });
  });
});
