import { newLogicalId } from "@rumik/domain/scope";
import { AGENTIC_WORKFLOW } from "@rumik/domain/workflow";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

type Json = Record<string, any>;

async function call(t: TestConvex, name: string, key: string, body: unknown) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
  return { status: response.status, json: (parsed.data ?? parsed) as Json, error: parsed.error };
}

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const setRole = async (teamId: string, memberId: string, role: "lead" | "member") => {
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", memberId),
        )
        .collect();
      const found = row.find((candidate) => candidate.teamId === teamId);
      await ctx.db.patch(found!._id, { role });
    });
  };
  const addMemberToTeam = async (teamId: string, memberId: string) => {
    await olivia.mutation(api.teams.addTeamMember, { ...w, teamId, memberId });
  };
  const keyFor = async (
    memberId: string,
    scopes: ("read" | "workflow:write" | "publish" | "lease" | "drafts:write")[],
    teamIds?: string[],
  ) =>
    (
      await seedAgent(t, {
        workspaceId: s.workspaceId,
        memberId,
        scopes,
        ...(teamIds === undefined ? {} : { teamIds }),
      })
    ).key;
  return { t, s, w, olivia, setRole, addMemberToTeam, keyFor };
}

async function snapshot(t: TestConvex) {
  return await t.run(async (ctx) => {
    const statuses = (await ctx.db.query("statuses").collect())
      .map((row) => ({
        id: row.id,
        teamId: row.teamId,
        name: row.name,
        category: row.category,
        position: row.position,
        rev: row.rev,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const rules = (await ctx.db.query("automationRules").collect())
      .map((row) => ({
        id: row.id,
        teamId: row.teamId,
        trigger: row.trigger,
        action: row.action,
        repoLinkId: row.repoLinkId,
        targetBranchGlob: row.targetBranchGlob,
        allowBackward: row.allowBackward,
        enabled: row.enabled,
        position: row.position,
        stateVersion: row.stateVersion,
        archivedAt: row.archivedAt,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const operations = (await ctx.db.query("operations").collect()).map((row) => row.operationId);
    return { statuses, rules, operations };
  });
}

async function insertRepoLink(
  t: TestConvex,
  workspaceId: string,
  teamId: string,
  repoFullName: string,
  archivedAt?: number,
) {
  const id = newLogicalId();
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("repoLinks", {
      id,
      workspaceId,
      teamId,
      installationLogicalId: newLogicalId(),
      provider: "github",
      repoExternalId: String(Math.floor(Math.random() * 1_000_000)),
      repoFullName,
      defaultBranch: "main",
      createdBy: { kind: "system", id: "system" },
      createdAt: now,
      updatedAt: now,
      ...(archivedAt === undefined ? {} : { archivedAt }),
    });
  });
  return id;
}

async function secondWorkspace(t: TestConvex) {
  const identity = identityFor("zoe@example.com");
  const zoe = t.withIdentity(identity);
  const { workspaceId } = await zoe.mutation(api.workspaces.createWorkspace, {
    name: "Other Studio",
    slug: "other-studio",
    issuePrefix: "OTH",
    timezone: "UTC",
    displayName: "Zoe",
    firstTeam: { name: "Other Team", key: "OTA" },
  });
  const member = await t.run(async (ctx) => {
    const row = await ctx.db
      .query("members")
      .withIndex("by_ws_user", (q) =>
        q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
      )
      .first();
    return row!;
  });
  const key = (
    await seedAgent(t, {
      workspaceId,
      memberId: member.id,
      scopes: ["read", "workflow:write"],
    })
  ).key;
  return { workspaceId, teamKey: "OTA", key };
}

describe("workflow authorization", () => {
  it("refuses a key without workflow:write before reading the team, also on dryRun", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read"]);
    for (const dryRun of [false, true]) {
      const refused = await call(x.t, "workflow.apply", key, {
        teamKey: "NO-SUCH-TEAM",
        document: {},
        ...(dryRun ? { dryRun: true } : {}),
      });
      expect(refused.status).toBe(403);
      expect(refused.error).toMatchObject({ code: "FORBIDDEN", data: { reason: "scope" } });
    }
  });

  it("requires read for workflow.get, but a non-lead member can read with read", async () => {
    const x = await setup();
    const onlyWrite = await x.keyFor(x.s.olivia.memberId, ["workflow:write"]);
    expect((await call(x.t, "workflow.get", onlyWrite, { teamKey: "TMA" })).status).toBe(403);
    const aliceRead = await x.keyFor(x.s.alice.memberId, ["read"]);
    const shown = await call(x.t, "workflow.get", aliceRead, { teamKey: "TMA" });
    expect(shown.status).toBe(200);
    expect(shown.json.statuses.map((row: Json) => row.name)).toContain("In Review");
    const apply = await call(x.t, "workflow.apply", aliceRead, {
      teamKey: "TMA",
      document: { statuses: [{ name: "X", category: "backlog" }] },
    });
    expect(apply.status).toBe(403);
    expect(apply.error.code).toBe("FORBIDDEN");
  });

  it("refuses a member who is not the team's lead, on apply and dryRun", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.alice.memberId, ["workflow:write"]);
    for (const dryRun of [false, true]) {
      const refused = await call(x.t, "workflow.apply", key, {
        teamKey: "TMA",
        document: { statuses: [{ name: "X", category: "backlog" }] },
        ...(dryRun ? { dryRun: true } : {}),
      });
      expect(refused.status).toBe(403);
      expect(refused.error.code).toBe("FORBIDDEN");
    }
  });

  it("lets a lead apply in their team and refuses again once demoted", async () => {
    const x = await setup();
    await x.setRole(x.s.teamA, x.s.bob.memberId, "lead");
    const key = await x.keyFor(x.s.bob.memberId, ["workflow:write"]);
    const ok = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
      dryRun: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.json.changes).toHaveLength(1);
    await x.setRole(x.s.teamA, x.s.bob.memberId, "member");
    const refused = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
      dryRun: true,
    });
    expect(refused.status).toBe(403);
    expect(refused.error.code).toBe("FORBIDDEN");
  });

  it("lets an admin apply in their teams", async () => {
    const x = await setup();
    await x.addMemberToTeam(x.s.teamA, x.s.carol.memberId);
    const key = await x.keyFor(x.s.carol.memberId, ["workflow:write"], [x.s.teamA]);
    const ok = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
      dryRun: true,
    });
    expect(ok.status).toBe(200);
  });

  it("a key cut to another team gets NOT_FOUND, even for an owner", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"], [x.s.teamA]);
    for (const route of [
      ["workflow.get", { teamKey: "TMB" }],
      ["workflow.apply", { teamKey: "TMB", document: {} }],
    ] as const) {
      const refused = await call(x.t, route[0], key, route[1]);
      expect(refused.status).toBe(404);
      expect(refused.error.code).toBe("NOT_FOUND");
    }
  });

  it("a key of another workspace gets NOT_FOUND from show and apply, and writes nothing", async () => {
    const x = await setup();
    const other = await secondWorkspace(x.t);
    const before = await snapshot(x.t);
    for (const route of [
      ["workflow.get", { teamKey: "TMA" }],
      [
        "workflow.apply",
        {
          teamKey: "TMA",
          document: { statuses: [{ name: "Triage", category: "backlog" }] },
        },
      ],
    ] as const) {
      const refused = await call(x.t, route[0], other.key, route[1]);
      expect(refused.status).toBe(404);
      expect(refused.error.code).toBe("NOT_FOUND");
    }
    const homeKey = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const cross = await call(x.t, "workflow.apply", homeKey, {
      teamKey: other.teamKey,
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
    });
    expect(cross.status).toBe(404);
    expect(await snapshot(x.t)).toEqual(before);
  });
});

describe("workflow apply", () => {
  it("dryRun reports changes and writes nothing", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["workflow:write"]);
    const before = await snapshot(x.t);
    const dry = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: AGENTIC_WORKFLOW,
      dryRun: true,
    });
    expect(dry.status).toBe(200);
    expect(dry.json.changes.length).toBeGreaterThan(0);
    expect(await snapshot(x.t)).toEqual(before);
  });

  it("applies the agentic preset, renames In Review and places new statuses midway", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const applied = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: AGENTIC_WORKFLOW,
    });
    expect(applied.status).toBe(200);
    expect(applied.json.changes.map((c: Json) => c.kind)).toEqual([
      "status.create",
      "status.rename",
      "status.create",
      "status.create",
      "rule.create",
      "rule.create",
      "rule.create",
    ]);
    const shown = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(shown.status).toBe(200);
    expect(shown.json.statuses).toEqual([
      { name: "Backlog", category: "backlog" },
      { name: "Todo", category: "unstarted" },
      { name: "Spec Review", category: "unstarted" },
      { name: "Ready for Agent work", category: "unstarted" },
      { name: "In Progress", category: "started" },
      { name: "Code Review", category: "review" },
      { name: "Changes Requested", category: "review" },
      { name: "Manual QA", category: "review" },
      { name: "Done", category: "completed" },
      { name: "Canceled", category: "canceled" },
    ]);
    const statuses = (await x.t.run((ctx) => ctx.db.query("statuses").collect())).filter(
      (row) => row.teamId === x.s.teamA,
    );
    const positionOf = (name: string) => statuses.find((row) => row.name === name)?.position;
    expect(positionOf("Ready for Agent work")).toBe(2.5);
    expect(positionOf("Changes Requested")).toBe(4.5);
    expect(positionOf("Manual QA")).toBe(4.75);
    expect(statuses.some((row) => row.name === "In Review")).toBe(false);
    expect(shown.json.rules).toEqual([
      {
        on: "open_without_changes_requested",
        moveTo: "Code Review",
        allowBackward: true,
      },
      { on: "any_changes_requested", moveTo: "Changes Requested", allowBackward: true },
      { on: "all_closing_merged", moveTo: "Manual QA" },
    ]);

    const before = await snapshot(x.t);
    const again = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: AGENTIC_WORKFLOW,
    });
    expect(again.status).toBe(200);
    expect(again.json.changes).toEqual([]);
    expect(await snapshot(x.t)).toEqual(before);

    const fromShow = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: shown.json,
    });
    expect(fromShow.status).toBe(200);
    expect(fromShow.json.changes).toEqual([]);
    expect(await snapshot(x.t)).toEqual(before);
  });

  it("places a first new status below the minimum and one after the maximum at prev + 1", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["workflow:write"]);
    const first = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
    });
    expect(first.status).toBe(200);
    const afterFirst = await x.t.run((ctx) =>
      ctx.db
        .query("statuses")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", x.s.workspaceId).eq("teamId", x.s.teamA),
        )
        .collect(),
    );
    expect(afterFirst.find((row) => row.name === "Triage")?.position).toBe(-1);
    const last = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        statuses: [
          { name: "Canceled", category: "canceled" },
          { name: "Released", category: "completed" },
        ],
      },
    });
    expect(last.status).toBe(200);
    const afterLast = await x.t.run((ctx) =>
      ctx.db
        .query("statuses")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", x.s.workspaceId).eq("teamId", x.s.teamA),
        )
        .collect(),
    );
    expect(afterLast.find((row) => row.name === "Released")?.position).toBe(7);
    expect(afterLast.some((row) => row.name === "Triage")).toBe(true);
  });

  it("renames case-insensitively and leaves unlisted statuses untouched", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const renamed = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        statuses: [{ name: "Code Review", category: "review", renameFrom: "in review" }],
      },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.json.changes).toEqual([
      { kind: "status.rename", from: "In Review", to: "Code Review" },
    ]);
    const list = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(list.json.statuses.map((row: Json) => row.name)).toEqual([
      "Backlog",
      "Todo",
      "Spec Review",
      "In Progress",
      "Code Review",
      "Done",
      "Canceled",
    ]);
    const again = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        statuses: [{ name: "Code Review", category: "review", renameFrom: "In Review" }],
      },
    });
    expect(again.json.changes).toEqual([]);
  });

  it("refuses category clashes and duplicates, writing nothing", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["workflow:write"]);
    const before = await snapshot(x.t);
    const cases = [
      { statuses: [{ name: "In Review", category: "started" }] },
      { statuses: [{ name: "Code Review", category: "started", renameFrom: "In Review" }] },
      {
        statuses: [
          { name: "One", category: "backlog" },
          { name: "one", category: "backlog" },
        ],
      },
      {
        statuses: [
          { name: "One", category: "backlog", renameFrom: "In Review" },
          { name: "Two", category: "review", renameFrom: "in review" },
        ],
      },
    ];
    for (const document of cases) {
      const refused = await call(x.t, "workflow.apply", key, { teamKey: "TMA", document });
      expect(refused.status).toBe(400);
      expect(refused.error.code).toBe("VALIDATION");
    }
    expect(await snapshot(x.t)).toEqual(before);
  });
});

describe("workflow rules", () => {
  it("leaves rules untouched when absent, and supports no_action and disabled rules", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const seeded = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "all_draft", moveTo: null },
          { on: "any_open", moveTo: "In Progress", enabled: false },
        ],
      },
    });
    expect(seeded.status).toBe(200);
    const rules = await x.t.run((ctx) => ctx.db.query("automationRules").collect());
    expect(rules).toHaveLength(2);
    expect(rules.find((row) => row.trigger === "all_draft")?.action).toEqual({
      kind: "no_action",
    });
    expect(rules.find((row) => row.trigger === "any_open")?.enabled).toBe(false);
    const shown = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(shown.json.rules).toEqual([
      { on: "all_draft", moveTo: null },
      { on: "any_open", moveTo: "In Progress", enabled: false },
    ]);
    const statusOnly = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [{ name: "Triage", category: "backlog" }] },
    });
    expect(statusOnly.status).toBe(200);
    expect(await x.t.run((ctx) => ctx.db.query("automationRules").collect())).toHaveLength(2);
  });

  it("reordering updates positions without bumping stateVersion", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "any_open", moveTo: "In Progress" },
          { on: "all_draft", moveTo: null },
        ],
      },
    });
    const rules = await x.t.run((ctx) => ctx.db.query("automationRules").collect());
    for (const row of rules) {
      await x.t.run((ctx) => ctx.db.patch(row._id, { stateVersion: 7 }));
    }
    const swapped = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "all_draft", moveTo: null },
          { on: "any_open", moveTo: "In Progress" },
        ],
      },
    });
    expect(swapped.status).toBe(200);
    expect(swapped.json.changes.map((c: Json) => c.kind)).toEqual(["rule.reorder", "rule.reorder"]);
    const after = await x.t.run((ctx) => ctx.db.query("automationRules").collect());
    const byTrigger = (trigger: string) => after.find((row) => row.trigger === trigger)!;
    expect(byTrigger("all_draft").position).toBe(10);
    expect(byTrigger("any_open").position).toBe(20);
    expect(byTrigger("all_draft").stateVersion).toBe(7);
    expect(byTrigger("any_open").stateVersion).toBe(7);
    const again = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "all_draft", moveTo: null },
          { on: "any_open", moveTo: "In Progress" },
        ],
      },
    });
    expect(again.json.changes).toEqual([]);
  });

  it("replaces rules when present: archives the rest and creates missing ones", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "any_open", moveTo: "In Progress" },
          { on: "all_draft", moveTo: null },
        ],
      },
    });
    const replaced = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { rules: [{ on: "any_approved", moveTo: "In Review" }] },
    });
    expect(replaced.status).toBe(200);
    const all = await x.t.run((ctx) => ctx.db.query("automationRules").collect());
    const live = all.filter((row) => row.archivedAt === undefined);
    const archived = all.filter((row) => row.archivedAt !== undefined);
    expect(live.map((row) => row.trigger)).toEqual(["any_approved"]);
    expect(archived.map((row) => row.trigger).sort()).toEqual(["all_draft", "any_open"]);
    expect(archived.every((row) => (row.stateVersion ?? 0) >= 1)).toBe(true);
  });

  it("resolves a linked repository case-insensitively and refuses an unlinked one", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const linkId = await insertRepoLink(x.t, x.s.workspaceId, x.s.teamA, "Acme/App");
    const refused = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { rules: [{ on: "any_open", moveTo: "In Progress", repo: "other/repo" }] },
    });
    expect(refused.status).toBe(400);
    expect(refused.error.code).toBe("VALIDATION");
    const applied = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          {
            on: "any_open",
            moveTo: "In Progress",
            repo: "acme/app",
            branch: "main",
          },
        ],
      },
    });
    expect(applied.status).toBe(200);
    const rules = await x.t.run((ctx) => ctx.db.query("automationRules").collect());
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      repoLinkId: linkId,
      targetBranchGlob: "main",
      action: { kind: "set_status" },
    });
    const shown = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(shown.json.rules).toEqual([
      { on: "any_open", moveTo: "In Progress", repo: "Acme/App", branch: "main" },
    ]);
  });

  it("lists a rule whose repository was unlinked apart from the document", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const archivedLink = await insertRepoLink(
      x.t,
      x.s.workspaceId,
      x.s.teamA,
      "acme/old",
      Date.now(),
    );
    await x.t.run(async (ctx) => {
      const statuses = await ctx.db
        .query("statuses")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", x.s.workspaceId).eq("teamId", x.s.teamA),
        )
        .collect();
      const inProgress = statuses.find((row) => row.name === "In Progress")!;
      await ctx.db.insert("automationRules", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        teamId: x.s.teamA,
        provider: "github",
        trigger: "any_open",
        repoLinkId: archivedLink,
        action: { kind: "set_status", statusId: inProgress.id },
        position: 10,
        enabled: true,
        createdBy: { kind: "member", id: x.s.olivia.memberId },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    const shown = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(shown.json.rules).toEqual([]);
    expect(shown.json.unlinkedRepoRules).toEqual([
      {
        on: "any_open",
        moveTo: "In Progress",
        repo: "acme/old",
        repoLinkId: archivedLink,
      },
    ]);

    const applied = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [], rules: [] },
    });
    expect(applied.json.changes).toEqual([]);
    const after = await call(x.t, "workflow.get", key, { teamKey: "TMA" });
    expect(after.json.unlinkedRepoRules).toEqual(shown.json.unlinkedRepoRules);
  });

  it("names the repository of a rule it is about to archive", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    await insertRepoLink(x.t, x.s.workspaceId, x.s.teamA, "acme/web");
    await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        statuses: [],
        rules: [{ on: "any_open", moveTo: "In Progress", repo: "acme/web" }],
      },
    });
    const preview = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: { statuses: [], rules: [] },
      dryRun: true,
    });
    expect(preview.json.changes).toEqual([
      expect.objectContaining({
        kind: "rule.archive",
        rule: expect.objectContaining({ repo: "acme/web" }),
      }),
    ]);
  });

  it("refuses duplicate rules and validates the whole document before anything is written", async () => {
    const x = await setup();
    const key = await x.keyFor(x.s.olivia.memberId, ["read", "workflow:write"]);
    const before = await snapshot(x.t);
    const duplicate = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "any_open", moveTo: "In Progress" },
          { on: "any_open", moveTo: "In Progress" },
        ],
      },
    });
    expect(duplicate.status).toBe(400);
    const invalid = await call(x.t, "workflow.apply", key, {
      teamKey: "TMA",
      document: {
        statuses: [{ name: "Triage", category: "backlog" }],
        rules: [
          { on: "any_open", moveTo: "In Progress" },
          { on: "any_open", moveTo: "Ghost" },
        ],
      },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.error.code).toBe("VALIDATION");
    expect(await snapshot(x.t)).toEqual(before);
  });
});
