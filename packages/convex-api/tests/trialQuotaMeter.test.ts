import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace } from "./helpers";

afterEach(() => vi.unstubAllEnvs());

const code = (c: string) => ({ data: { code: c } });
const CAPS = {
  TRIAL_MAX_ISSUES_PER_WORKSPACE: "2",
  TRIAL_MAX_DOCS_PER_WORKSPACE: "2",
  // The seeded workspace already holds 4 active members: 4 of 4 is exactly 100%.
  TRIAL_MAX_MEMBERS_PER_WORKSPACE: "4",
  TRIAL_MAX_WORKSPACES: "1",
};

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const createIssue = (title: string) =>
    olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title,
    });
  const createDoc = (title: string) => {
    const docId = newLogicalId();
    return olivia
      .mutation(api.docs.createDoc, {
        ...w,
        operationId: newLogicalId(),
        docId,
        scopeKey: `team:${s.teamA}`,
        title,
      })
      .then(() => docId);
  };
  return { t, s, w, olivia, alice, createIssue, createDoc };
}

describe("workspaces:getTrialQuotaUsage", () => {
  it("answers { enforced: false } on a deployment that is not a trial, whatever the table holds", async () => {
    const x = await setup();
    await x.createIssue("One");
    expect(await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w)).toEqual({
      enforced: false,
    });
    for (const value of ["", "false", "TRUE", "1"]) {
      vi.stubEnv("TRIAL_SANDBOX_MODE", value);
      expect(await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w)).toEqual({
        enforced: false,
      });
    }
  });

  it("reports owned workspaces, active plus pending members, allocated issues and docs, and the agent-key flag", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    vi.stubEnv("TRIAL_MAX_MEMBERS_PER_WORKSPACE", "6");
    await x.createIssue("One");
    await x.createIssue("Two");
    await x.createDoc("Spec");
    await x.olivia.mutation(api.invitations.createInvitation, {
      ...x.w,
      email: "dave@example.com",
      role: "member",
      teamIds: [],
    });

    const result = await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(result).toEqual({
      enforced: true,
      limits: {
        maxWorkspaces: 1,
        maxMembersPerWorkspace: 6,
        maxTeamsPerWorkspace: 2,
        maxIssuesPerWorkspace: 500,
        maxDocsPerWorkspace: 50,
        allowAgentKeys: false,
      },
      usage: {
        workspaces: { used: 1, limit: 1 },
        members: { used: 5, limit: 6 },
        teams: { used: 2, limit: 2 },
        issues: { used: 2, limit: 500 },
        docs: { used: 1, limit: 50 },
        allowAgentKeys: false,
      },
    });
  });

  it("counts the caller's own owner memberships, so a member who owns nothing sees 0 of 1", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    const result = await x.alice.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(result).toMatchObject({ enforced: true, usage: { workspaces: { used: 0, limit: 1 } } });
  });

  it("counts the owner memberships of every workspace, not only the one being viewed", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    vi.stubEnv("TRIAL_MAX_WORKSPACES", "3");
    await x.t.run(async (ctx) => {
      const owned = (await ctx.db.query("members").collect()).find(
        (row) => row.workspaceId === x.s.workspaceId && row.role === "owner",
      )!;
      const { _id, _creationTime, ...rest } = owned;
      for (let n = 0; n < 2; n += 1) {
        await ctx.db.insert("members", {
          ...rest,
          id: newLogicalId(),
          workspaceId: newLogicalId(),
        });
      }
    });
    const result = await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(result).toMatchObject({
      enforced: true,
      usage: { workspaces: { used: 3, limit: 3 } },
    });
  });

  it("shows a per-workspace override, not the deployment default", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceQuotas", {
        workspaceId: x.s.workspaceId,
        maxIssues: 900,
        allowAgentKeys: true,
        updatedAt: Date.now(),
      }),
    );
    const result = await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(result).toMatchObject({
      enforced: true,
      usage: { issues: { limit: 900 }, allowAgentKeys: true },
    });
  });

  it("refuses a caller who is not a member, and a read leaves the counted tables as they were", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    const tables = [
      "issueCounters",
      "docCounters",
      "workspaceQuotas",
      "members",
      "invitations",
    ] as const;
    const snapshot = () =>
      x.t.run(async (ctx) => Promise.all(tables.map((name) => ctx.db.query(name).collect())));
    const before = await snapshot();
    await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(await snapshot()).toEqual(before);

    const stranger = x.t.withIdentity(identityFor("stranger@example.com"));
    await expect(stranger.query(api.workspaces.getTrialQuotaUsage, x.w)).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });
  });
});

describe("cap-proof reads and export (R1): a workspace at 100% of every trial cap", () => {
  it("still reads, syncs and exports everything, while creating more is refused", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    for (const [name, value] of Object.entries(CAPS)) vi.stubEnv(name, value);

    const first = await x.createIssue("First issue");
    const second = await x.createIssue("Second issue");
    const docA = await x.createDoc("First doc");
    const docB = await x.createDoc("Second doc");

    // Every cap is exactly full, and the cap is real: another create is refused.
    const meter = await x.olivia.query(api.workspaces.getTrialQuotaUsage, x.w);
    expect(meter).toMatchObject({
      enforced: true,
      usage: {
        workspaces: { used: 1, limit: 1 },
        members: { used: 4, limit: 4 },
        issues: { used: 2, limit: 2 },
        docs: { used: 2, limit: 2 },
      },
    });
    await expect(x.createIssue("Third")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await expect(x.createDoc("Third")).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await expect(
      x.olivia.mutation(api.invitations.createInvitation, {
        ...x.w,
        email: "dave@example.com",
        role: "member",
        teamIds: [],
      }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));
    await expect(
      x.olivia.mutation(api.workspaces.createWorkspace, {
        name: "Second",
        slug: "second",
        issuePrefix: "SEC",
        timezone: "UTC",
        displayName: "Olivia",
        firstTeam: { name: "T", key: "TT" },
      }),
    ).rejects.toMatchObject(code("TRIAL_LIMIT_REACHED"));

    // Reads: issues and docs.
    const issues = await x.olivia.query(api.issues.listTeamIssues, { ...x.w, teamId: x.s.teamA });
    expect(issues).toHaveLength(2);
    const issueKey = `RMK-${second.number}`;
    expect(await x.olivia.query(api.issues.getIssueByKey, { ...x.w, key: issueKey })).toMatchObject(
      { number: second.number },
    );
    const docs = await x.olivia.query(api.docs.listDocs, {
      ...x.w,
      scopeKey: `team:${x.s.teamA}`,
      folderId: null,
    });
    expect(docs).toHaveLength(2);
    for (const docId of [docA, docB]) {
      expect(await x.olivia.query(api.docs.getDoc, { ...x.w, docId })).toMatchObject({ id: docId });
      expect(
        await x.olivia.query(api.bodies.getBody, { ...x.w, rootKind: "doc", rootId: docId }),
      ).toBeDefined();
    }
    expect(
      await x.olivia.query(api.bodies.getBody, {
        ...x.w,
        rootKind: "issue",
        rootId: first.issueId,
      }),
    ).toBeDefined();

    // Sync and full export: heads, a reconcile-free pull, and every page of every warm scope.
    const { accessVersion, heads } = await x.olivia.query(api.sync.syncHeads, x.w);
    expect(Object.keys(heads).length).toBeGreaterThan(0);
    const pull = await x.olivia.query(api.sync.syncPull, {
      ...x.w,
      clientAccessVersion: accessVersion,
      cursors: heads,
    });
    expect(pull.kind).toBe("ok");
    const exported = new Map<string, number>();
    for (const scopeKey of Object.keys(heads)) {
      let page: { tableIndex: number; cursor: string | null } | undefined;
      for (let guard = 0; guard < 50; guard++) {
        const result = await x.olivia.query(api.sync.bootstrapScope, {
          ...x.w,
          scopeKey,
          ...(page === undefined ? {} : { page }),
        });
        for (const { table } of result.rows) exported.set(table, (exported.get(table) ?? 0) + 1);
        if (result.next === null) break;
        page = result.next;
      }
    }
    expect(exported.get("issues")).toBe(2);
    expect(exported.get("docs")).toBe(2);
    const root = await x.olivia.query(api.sync.fetchRoot, {
      ...x.w,
      rootKind: "issue",
      rootId: first.issueId,
    });
    expect(root.kind).toBe("ok");
  });

  it("serves the agent read routes (issues.list, docs.list, docs.get) at 100% too", async () => {
    const x = await setup();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    for (const [name, value] of Object.entries(CAPS)) vi.stubEnv(name, value);
    await x.createIssue("First issue");
    await x.createIssue("Second issue");
    const docId = await x.createDoc("First doc");
    await x.createDoc("Second doc");
    const doc = await x.olivia.query(api.docs.getDoc, { ...x.w, docId });
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.olivia.memberId,
      scopes: ["read"],
      teamIds: [x.s.teamA],
    });
    const run = async (name: string, body: unknown) => {
      const response = await x.t.fetch(`/agent/v1/${name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.key}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: ((await response.json()) as { data: any }).data };
    };

    const issues = await run("issues.list", { teamKey: "TMA" });
    expect(issues.status).toBe(200);
    expect(issues.json.issues).toHaveLength(2);
    const docs = await run("docs.list", {});
    expect(docs.status).toBe(200);
    expect(docs.json.docs).toHaveLength(2);
    const got = await run("docs.get", { key: (doc as { key: string }).key });
    expect(got.status).toBe(200);
  });
});
