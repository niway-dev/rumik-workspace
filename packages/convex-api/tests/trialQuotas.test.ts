import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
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
      maxMembersPerWorkspace: 3,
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
        TRIAL_MAX_ISSUES_PER_WORKSPACE: "20",
        TRIAL_MAX_DOCS_PER_WORKSPACE: "5",
        TRIAL_ALLOW_AGENT_KEYS: "true",
      }),
    ).toEqual({
      maxWorkspaces: 2,
      maxMembersPerWorkspace: 10,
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

describe("assertUnderTrialCap", () => {
  it("allows below the cap and throws TRIAL_LIMIT_REACHED at it, with the resource and limit", () => {
    expect(() => assertUnderTrialCap("issues", 499, 500)).not.toThrow();
    let thrown: unknown;
    try {
      assertUnderTrialCap("workspaces", 1, 1);
    } catch (error) {
      thrown = error;
    }
    expect(errorData(thrown)).toMatchObject({ code: "TRIAL_LIMIT_REACHED" });
    expect((thrown as { data: Record<string, unknown> }).data).toMatchObject({
      resource: "workspaces",
      limit: 1,
    });
    expect(errorMessage(thrown)).toMatch(/trial sandbox/i);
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
