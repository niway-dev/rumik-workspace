import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

type AuditRow = Doc<"auditEvents">;

const allEvents = (t: TestConvex) => t.run((ctx) => ctx.db.query("auditEvents").collect());
const eventsOf = async (t: TestConvex, action: AuditRow["action"]) =>
  (await allEvents(t)).filter((event) => event.action === action);

async function callAgent(t: TestConvex, key: string, name: string, body: unknown) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

describe("security log: workflow and GitHub rule events", () => {
  it("records rule create, update and archive from workflow.apply", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const { agentId, key } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      scopes: ["read", "workflow:write"],
    });
    const actor = { kind: "agent", id: agentId };
    const onBehalfOf = { kind: "member", id: s.olivia.memberId };

    const first = await callAgent(t, key, "workflow.apply", {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "all_draft", moveTo: null },
          { on: "any_open", moveTo: "In Progress" },
        ],
      },
    });
    expect(first.status).toBe(200);
    const createdRows = await t.run((ctx) => ctx.db.query("automationRules").collect());
    const createdEvents = await eventsOf(t, "github.rule_created");
    expect(createdEvents).toHaveLength(2);
    expect(createdEvents.map((event) => event.target?.id).sort()).toEqual(
      createdRows.map((row) => row.id).sort(),
    );
    for (const event of createdEvents) {
      expect(event).toMatchObject({
        workspaceId: s.workspaceId,
        action: "github.rule_created",
        actor,
        onBehalfOf,
        outcome: "success",
      });
      expect(event.target?.kind).toBe("rule");
      expect(event.metadata?.teamId).toBe(s.teamA);
      expect(event.metadata?.ruleId).toBe(event.target?.id);
    }

    const second = await callAgent(t, key, "workflow.apply", {
      teamKey: "TMA",
      document: {
        rules: [
          { on: "any_open", moveTo: "In Progress" },
          { on: "all_draft", moveTo: null },
        ],
      },
    });
    expect(second.status).toBe(200);
    const updatedEvents = await eventsOf(t, "github.rule_updated");
    expect(updatedEvents).toHaveLength(2);
    expect(updatedEvents.map((event) => event.target?.id).sort()).toEqual(
      createdRows.map((row) => row.id).sort(),
    );
    expect(updatedEvents[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor,
      onBehalfOf,
      metadata: { teamId: s.teamA },
    });

    const third = await callAgent(t, key, "workflow.apply", {
      teamKey: "TMA",
      document: { rules: [{ on: "all_draft", moveTo: null }] },
    });
    expect(third.status).toBe(200);
    const archivedEvents = await eventsOf(t, "github.rule_archived");
    expect(archivedEvents).toHaveLength(1);
    expect(archivedEvents[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor,
      onBehalfOf,
      target: { kind: "rule", id: expect.any(String) },
      metadata: { teamId: s.teamA },
    });

    const dry = await callAgent(t, key, "workflow.apply", {
      teamKey: "TMA",
      dryRun: true,
      document: {
        rules: [
          { on: "all_draft", moveTo: null },
          { on: "any_approved", moveTo: "In Review" },
        ],
      },
    });
    expect(dry.status).toBe(200);
    expect(await eventsOf(t, "github.rule_created")).toHaveLength(2);
  });

  it("records seeded default rules and is idempotent when none are created", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const first = await olivia.mutation(api.github.seedDefaultRules, {
      workspaceId: s.workspaceId,
      teamId: s.teamA,
    });
    expect(first).toEqual({ created: 5 });
    const rows = await t.run((ctx) => ctx.db.query("automationRules").collect());
    const created = await eventsOf(t, "github.rule_created");
    expect(created).toHaveLength(5);
    expect(created.map((event) => event.target?.id).sort()).toEqual(
      rows.map((row) => row.id).sort(),
    );
    for (const event of created) {
      expect(event).toMatchObject({
        workspaceId: s.workspaceId,
        actor: { kind: "member", id: s.olivia.memberId },
        target: { kind: "rule" },
        metadata: { teamId: s.teamA },
      });
    }
    const second = await olivia.mutation(api.github.seedDefaultRules, {
      workspaceId: s.workspaceId,
      teamId: s.teamA,
    });
    expect(second).toEqual({ created: 0 });
    expect(await eventsOf(t, "github.rule_created")).toHaveLength(5);
  });

  it("records an installation removed by GitHub as a system disconnect", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const installationLogicalId = newLogicalId();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("githubInstallations", {
        id: installationLogicalId,
        workspaceId: s.workspaceId,
        provider: "github",
        installationId: "777",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: s.olivia.memberId,
        createdAt: now,
        updatedAt: now,
      });
    });
    await t.mutation(internal.githubInternal.applyInstallationState, {
      installationId: "777",
      state: "removed",
    });
    const events = await eventsOf(t, "github.installation_disconnected");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: { kind: "system", id: "system" },
      target: { kind: "github_installation", id: installationLogicalId },
      outcome: "success",
      metadata: { installationId: "777", count: 0 },
    });
  });
});

describe("security log: memberships, keys and operator reads", () => {
  it("logs only the teams an accepted invitation actually joins", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const invite = await olivia.mutation(api.invitations.createInvitation, {
      workspaceId: s.workspaceId,
      email: "joined@example.com",
      role: "member",
      teamIds: [s.teamA, s.teamB],
    });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(row!._id, { archivedAt: Date.now() });
    });
    await t
      .withIdentity(identityFor("joined@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: invite.token });
    const accepted = await eventsOf(t, "invitation.accepted");
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.metadata?.teamIds).toEqual([s.teamA]);
  });

  it("records an agent key's personal scope and the teams it reaches", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const { agentId } = await olivia.mutation(api.agents.createAgent, {
      workspaceId: s.workspaceId,
      name: "Scoped",
    });
    const key = await olivia.mutation(api.agents.mintAgentKey, {
      workspaceId: s.workspaceId,
      agentId,
      scopes: ["read"],
      personalScope: true,
    });
    const narrow = await olivia.mutation(api.agents.mintAgentKey, {
      workspaceId: s.workspaceId,
      agentId,
      scopes: ["read"],
      teamIds: [s.teamA],
      personalScope: false,
    });
    const minted = await eventsOf(t, "agent.key_minted");
    expect(minted).toHaveLength(2);
    const first = minted.find((event) => event.target?.id === key.keyId)!;
    expect(first.metadata).toMatchObject({
      agentId,
      keyId: key.keyId,
      keyScopes: ["read"],
      personalScope: true,
      scopeKeys: [`team:${s.teamA}`, `team:${s.teamB}`].sort(),
    });
    const second = minted.find((event) => event.target?.id === narrow.keyId)!;
    expect(second.metadata).toMatchObject({
      agentId,
      keyId: narrow.keyId,
      personalScope: false,
      scopeKeys: [`team:${s.teamA}`],
    });
  });

  it("keeps the allowlist status read a query and records its event in a separate mutation", async () => {
    const t = newTest();
    const recordedBefore = await allEvents(t);
    const status = await t.query(internal.signupAllowlist.getAllowlistStatus, {});
    expect(status.entries).toEqual([]);
    expect(await allEvents(t)).toHaveLength(recordedBefore.length);
    expect(await eventsOf(t, "operator.allowlist_status_read")).toEqual([]);

    vi.stubEnv("OPS_API_SECRET", "ops-secret-".padEnd(40, "x"));
    const response = await t.fetch("/ops/v1/allowlist.status", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${"ops-secret-".padEnd(40, "x")}`,
      },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    const read = await eventsOf(t, "operator.allowlist_status_read");
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({
      actor: { kind: "operator", id: "unknown" },
      target: { kind: "allowlist", id: "allowlist" },
      metadata: { count: 0 },
    });
  });
});
