import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "structure:write";
const ALL: Scope[] = ["read", "drafts:write", "publish", "structure:write"];

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const keyFor = async (memberId: string, scopes: Scope[] = ALL, teamIds?: string[]) =>
    await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId,
      scopes,
      ...(teamIds === undefined ? {} : { teamIds }),
    });
  const call = async (name: string, key: string, body: Json) => {
    const response = await t.fetch(`/agent/v1/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
    return { status: response.status, data: parsed.data as Json, error: parsed.error as Json };
  };
  const label = (key: string, body: Json) =>
    call("labels.create", key, { operationId: newLogicalId(), teamKey: "TMA", ...body });
  const team = (key: string, body: Json = {}) =>
    call("teams.create", key, {
      operationId: newLogicalId(),
      name: "Legacy",
      key: "LEG",
      ...body,
    });
  const rows = <T extends "teams" | "labels" | "teamMembers" | "statuses" | "automationRules">(
    table: T,
  ) => t.run((ctx) => ctx.db.query(table).collect());
  const operations = () => t.run((ctx) => ctx.db.query("operations").collect());
  const counts = async () => ({
    teams: (await rows("teams")).length,
    labels: (await rows("labels")).length,
    operations: (await operations()).length,
  });
  const memberLabel = async (scopeKey: string, name: string) =>
    (
      await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
        color: "#112233",
      })
    ).labelId;
  const setTeamRole = (teamId: string, memberId: string, role: "lead" | "member") =>
    olivia.mutation(api.teams.setTeamMemberRole, { ...w, teamId, memberId, role });
  const setRole = (memberId: string, role: "admin" | "member") =>
    olivia.mutation(api.members.updateMemberRole, { ...w, memberId, role });
  return {
    t,
    s,
    w,
    olivia,
    keyFor,
    call,
    label,
    team,
    rows,
    operations,
    counts,
    memberLabel,
    setTeamRole,
    setRole,
  };
}

const refused = (reason?: string) => ({
  status: 403,
  error: { code: "FORBIDDEN", ...(reason === undefined ? {} : { data: { reason } }) },
});

describe("structure:write is opt-in", () => {
  it("refuses both routes to a key without the scope and writes nothing", async () => {
    const x = await setup();
    const { key } = await x.keyFor(x.s.olivia.memberId, ["read", "drafts:write", "publish"]);
    const before = await x.counts();
    expect(await x.label(key, { name: "Bug" })).toMatchObject(refused("scope"));
    expect(await x.team(key)).toMatchObject(refused("scope"));
    expect(await x.counts()).toEqual(before);
  });

  it("can be ticked when a member mints a key", async () => {
    const x = await setup();
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, {
      ...x.w,
      name: "Importer",
    });
    const minted = await x.olivia.mutation(api.agents.mintAgentKey, {
      ...x.w,
      agentId,
      scopes: ["read", "structure:write"],
    });
    expect(await x.team(minted.key)).toMatchObject({ status: 200, data: { key: "LEG" } });
  });
});

describe("who the scope works for, checked at call time", () => {
  it("refuses a plain member's key", async () => {
    const x = await setup();
    const { key } = await x.keyFor(x.s.alice.memberId);
    const before = await x.counts();
    expect(await x.label(key, { name: "Bug" })).toMatchObject(refused());
    expect(await x.team(key)).toMatchObject(refused());
    expect(await x.counts()).toEqual(before);
  });

  it("lets a team lead create labels in that team, not teams, and stops after a demotion", async () => {
    const x = await setup();
    await x.setTeamRole(x.s.teamA, x.s.bob.memberId, "lead");
    const { key } = await x.keyFor(x.s.bob.memberId);
    expect(await x.label(key, { name: "Bug" })).toMatchObject({
      status: 200,
      data: { created: true },
    });
    expect(await x.label(key, { name: "Bug", teamKey: "TMB" })).toMatchObject(refused());
    expect(await x.team(key)).toMatchObject(refused());

    await x.setTeamRole(x.s.teamA, x.s.bob.memberId, "member");
    expect(await x.label(key, { name: "Chore" })).toMatchObject(refused());
  });

  it("refuses an admin demoted after the key was minted, also on a retry", async () => {
    const x = await setup();
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamA,
      memberId: x.s.carol.memberId,
    });
    const { key } = await x.keyFor(x.s.carol.memberId);
    const operationId = newLogicalId();
    expect(await x.team(key, { operationId })).toMatchObject({ status: 200 });
    expect(await x.label(key, { name: "Bug" })).toMatchObject({ status: 200 });

    await x.setRole(x.s.carol.memberId, "member");
    const before = await x.counts();
    expect(await x.team(key, { operationId })).toMatchObject(refused());
    expect(await x.team(key, { key: "SEC" })).toMatchObject(refused());
    expect(await x.label(key, { name: "Chore" })).toMatchObject(refused());
    expect(await x.counts()).toEqual(before);
  });

  it("refuses teams.create to a key limited to some teams, even all of them", async () => {
    const x = await setup();
    const before = await x.counts();
    for (const teamIds of [[x.s.teamA], [x.s.teamA, x.s.teamB]]) {
      const { key } = await x.keyFor(x.s.olivia.memberId, ALL, teamIds);
      expect(await x.team(key)).toMatchObject(refused());
    }
    expect(await x.counts()).toEqual(before);

    const limited = await x.keyFor(x.s.olivia.memberId, ALL, [x.s.teamA]);
    expect(await x.label(limited.key, { name: "Bug" })).toMatchObject({ status: 200 });
    expect(await x.label(limited.key, { name: "Bug", teamKey: "TMB" })).toMatchObject({
      status: 404,
      error: { code: "NOT_FOUND" },
    });
  });

  it("does not reach another workspace's team", async () => {
    const x = await setup();
    const identity = identityFor("zoe@example.com");
    await x.t.withIdentity(identity).mutation(api.workspaces.createWorkspace, {
      name: "Other Studio",
      slug: "other-studio",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zoe",
      firstTeam: { name: "Other Team", key: "OTA" },
    });
    const { key } = await x.keyFor(x.s.olivia.memberId);
    const before = await x.counts();
    expect(await x.label(key, { name: "Bug", teamKey: "OTA" })).toMatchObject({
      status: 404,
      error: { code: "NOT_FOUND" },
    });
    expect(await x.counts()).toEqual(before);
  });
});

describe("the writer teams.create uses for an agent", () => {
  it.each(["teamMembers", "statuses", "automationRules"] as const)(
    "refuses a %s row of the new team in another workspace",
    async (table) => {
      const x = await setup();
      const { keyHash } = await x.keyFor(x.s.olivia.memberId);
      const memberId = x.s.olivia.memberId;
      const insert = (workspaceId: string) =>
        runAsAgent(x.t, keyHash, async (ctx) => {
          const { rows } = ctx.sys.newAgentTeam();
          const teamId = newLogicalId();
          const scopeKey = `team:${teamId}`;
          const root = {
            rev: 1,
            createdAt: 0,
            updatedAt: 0,
            createdBy: ctx.access.actor,
            scopeKey,
          };
          await rows.insert("teams", {
            ...root,
            id: teamId,
            workspaceId: x.s.workspaceId,
            name: "Legacy",
            key: "LEG",
          });
          const row = { workspaceId, teamId };
          if (table === "teamMembers") {
            await rows.insert(table, {
              ...root,
              ...row,
              id: newLogicalId(),
              memberId,
              role: "lead",
            });
          } else if (table === "statuses") {
            await rows.insert(table, {
              ...root,
              ...row,
              id: newLogicalId(),
              name: "Backlog",
              category: "backlog",
              position: 0,
            });
          } else {
            await rows.insert(table, {
              ...row,
              id: newLogicalId(),
              provider: "github",
              trigger: "any_open",
              action: { kind: "no_action" },
              position: 0,
              enabled: true,
              createdBy: ctx.access.actor,
              createdAt: 0,
              updatedAt: 0,
            });
          }
        });

      await expect(insert("another-workspace")).rejects.toThrow("insert access not allowed");
      await expect(insert(x.s.workspaceId)).resolves.toBeNull();
    },
  );
});

describe("labels.create", () => {
  it("creates a team label with the default color, as the agent on behalf of the person", async () => {
    const x = await setup();
    const agent = await x.keyFor(x.s.olivia.memberId);
    const operationId = newLogicalId();
    const first = await x.label(agent.key, { operationId, name: " Bug " });
    expect(first).toMatchObject({
      status: 200,
      data: { name: "Bug", color: "#808080", scopeKey: `team:${x.s.teamA}`, created: true },
    });
    const operation = (await x.operations()).find((op) => op.operationId === operationId);
    expect(operation).toMatchObject({
      actor: { kind: "agent", id: agent.agentId },
      onBehalfOf: { kind: "member", id: x.s.olivia.memberId },
      source: "cli",
      rootKind: "label",
    });

    const replay = await x.label(agent.key, { operationId, name: "Bug" });
    expect(replay.data).toEqual(first.data);
    const again = await x.label(agent.key, { name: "bug", color: "#ff0000" });
    expect(again.data).toEqual({ ...first.data, created: false });
    expect((await x.rows("labels")).length).toBe(1);

    const colored = await x.label(agent.key, { name: "Feature", color: "#ff0000" });
    expect(colored.data).toMatchObject({ color: "#ff0000", created: true });
    expect(await x.label(agent.key, { name: "Red", color: "red" })).toMatchObject({
      status: 400,
      error: { code: "VALIDATION", data: { field: "color" } },
    });
  });

  it("returns a workspace label of that name and never creates one there", async () => {
    const x = await setup();
    const labelId = await x.memberLabel("ws", "Customer");
    const { key } = await x.keyFor(x.s.olivia.memberId);
    expect((await x.label(key, { name: "customer" })).data).toMatchObject({
      labelId,
      scopeKey: "ws",
      created: false,
    });
    await x.label(key, { name: "Bug" });
    const scopes = (await x.rows("labels")).map((row) => row.scopeKey);
    expect(scopes.filter((scope) => scope === "ws")).toHaveLength(1);
  });

  it("prefers the team's label when the workspace has one of the same name", async () => {
    const x = await setup();
    await x.memberLabel("ws", "Bug");
    const labelId = await x.memberLabel(`team:${x.s.teamA}`, "Bug");
    const { key } = await x.keyFor(x.s.olivia.memberId);
    expect((await x.label(key, { name: "bug" })).data).toMatchObject({
      labelId,
      scopeKey: `team:${x.s.teamA}`,
      created: false,
    });
  });

  it("answers ambiguous_name when two labels already share the name", async () => {
    const x = await setup();
    const labelId = await x.memberLabel(`team:${x.s.teamA}`, "Bug");
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("labels")
        .withIndex("by_logical_id", (q) => q.eq("id", labelId))
        .first();
      const { _id, _creationTime, ...copy } = row!;
      await ctx.db.insert("labels", { ...copy, id: newLogicalId() });
    });
    const { key } = await x.keyFor(x.s.olivia.memberId);
    expect(await x.label(key, { name: "bug" })).toMatchObject({
      status: 400,
      error: { code: "VALIDATION", data: { field: "name", reason: "ambiguous_name" } },
    });
  });
});

describe("teams.create", () => {
  it("creates the team with the person as lead, and the same key can write there", async () => {
    const x = await setup();
    const agent = await x.keyFor(x.s.olivia.memberId);
    const versionBefore = (await x.t.run((ctx) => ctx.db.query("members").collect())).find(
      (row) => row.id === x.s.olivia.memberId,
    )!.accessVersion;
    const operationId = newLogicalId();
    const created = await x.team(agent.key, { operationId });
    expect(created).toMatchObject({ status: 200, data: { name: "Legacy", key: "LEG" } });
    const teamId = created.data.teamId as string;

    expect((await x.rows("teamMembers")).filter((row) => row.teamId === teamId)).toMatchObject([
      { memberId: x.s.olivia.memberId, role: "lead" },
    ]);
    expect((await x.rows("statuses")).filter((row) => row.teamId === teamId)).toHaveLength(7);
    expect((await x.rows("automationRules")).filter((row) => row.teamId === teamId)).toEqual([]);

    const member = (await x.t.run((ctx) => ctx.db.query("members").collect())).find(
      (row) => row.id === x.s.olivia.memberId,
    )!;
    expect(member.accessVersion).toBe(versionBefore + 1);

    const written = (await x.operations()).filter((op) => op.actor.kind === "agent");
    expect(written.map((op) => op.rootKind).sort()).toEqual(
      ["member", "team", "teamMember", ...Array<string>(7).fill("status")].sort(),
    );
    for (const op of written) {
      expect(op).toMatchObject({
        actor: { kind: "agent", id: agent.agentId },
        onBehalfOf: { kind: "member", id: x.s.olivia.memberId },
        source: "cli",
      });
    }
    expect(written.find((op) => op.rootKind === "team")?.operationId).toBe(operationId);

    const audit = (await x.t.run((ctx) => ctx.db.query("auditEvents").collect())).filter(
      (row) => row.action === "team.created" && row.actor.kind === "agent",
    );
    expect(audit).toMatchObject([
      {
        actor: { id: agent.agentId },
        onBehalfOf: { kind: "member", id: x.s.olivia.memberId },
        target: { kind: "team", id: teamId },
      },
    ]);

    const label = await x.label(agent.key, { teamKey: "LEG", name: "Bug" });
    expect(label).toMatchObject({ status: 200, data: { created: true } });
    const issue = await x.call("issues.create", agent.key, {
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamKey: "LEG",
      title: "In the new team",
      labelIds: [label.data.labelId],
    });
    expect(issue).toMatchObject({ status: 200, data: { draft: false } });
    const teams = await x.olivia.query(api.teams.listTeams, x.w);
    expect(teams.find((row) => row.teamId === teamId)).toMatchObject({ myRole: "lead" });
  });

  it("replays by operationId and refuses a taken key", async () => {
    const x = await setup();
    const { key } = await x.keyFor(x.s.carol.memberId);
    const operationId = newLogicalId();
    const first = await x.team(key, { operationId });
    const before = await x.counts();
    const replay = await x.team(key, { operationId });
    expect(replay.data).toEqual(first.data);
    expect(await x.team(key, { name: "Other" })).toMatchObject({
      status: 409,
      error: { code: "CONFLICT", data: { field: "key" } },
    });
    expect(await x.team(key, { key: "lower" })).toMatchObject({
      status: 400,
      error: { code: "VALIDATION", data: { field: "key" } },
    });
    expect(await x.counts()).toEqual(before);
  });

  it("does not replay another agent's operationId", async () => {
    const x = await setup();
    const operationId = newLogicalId();
    const first = await x.keyFor(x.s.olivia.memberId);
    const second = await x.keyFor(x.s.olivia.memberId);
    await x.team(first.key, { operationId });
    expect(await x.team(second.key, { operationId })).toMatchObject({
      status: 409,
      error: { code: "CONFLICT" },
    });
  });

  it("gives the team its default rules when GitHub is connected", async () => {
    const x = await setup();
    await x.t.run((ctx) =>
      ctx.db.insert("githubInstallations", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        provider: "github",
        installationId: "1001",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: x.s.olivia.memberId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const agent = await x.keyFor(x.s.olivia.memberId);
    const created = await x.team(agent.key);
    const rules = (await x.rows("automationRules")).filter(
      (row) => row.teamId === created.data.teamId,
    );
    expect(rules.map((row) => row.trigger).sort()).toEqual([
      "all_closed_unmerged",
      "all_closing_merged",
      "all_draft",
      "any_in_review",
      "any_open",
    ]);
    expect(rules[0]!.createdBy).toEqual({ kind: "agent", id: agent.agentId });
  });
});

const issueBody = (teamKey = "TMA") => ({
  operationId: newLogicalId(),
  issueId: newLogicalId(),
  teamKey,
  title: "Imported",
});

describe("issues.create says what happened on a retry", () => {
  it("reports replayed, then deleted for the Trash and for a purge", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const { key } = await x.keyFor(x.s.olivia.memberId);
    const body = issueBody();
    const first = await x.call("issues.create", key, body);
    expect(first.data).not.toHaveProperty("replayed");
    expect(first.data).not.toHaveProperty("deleted");

    const retry = await x.call("issues.create", key, body);
    expect(retry.data).toEqual({ ...first.data, replayed: true });

    const batch = () => ({ ...x.w, operationId: newLogicalId(), issueIds: [body.issueId] });
    await x.olivia.mutation(api.issues.deleteIssues, batch());
    const trashed = await x.call("issues.create", key, body);
    expect(trashed.data).toEqual({ ...first.data, replayed: true, deleted: true });

    await x.olivia.mutation(api.issues.purgeIssues, batch());
    const purging = await x.call("issues.create", key, body);
    expect(purging.data).toMatchObject({ replayed: true, deleted: true });

    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", body.issueId))
        .first(),
    );
    expect(left).toBeNull();
    const purged = await x.call("issues.create", key, body);
    expect(purged.data).toEqual({ ...first.data, replayed: true, deleted: true });
  });

  it("answers CONFLICT to another agent's operationId, saying nothing about the issue", async () => {
    const x = await setup();
    const first = await x.keyFor(x.s.olivia.memberId);
    const second = await x.keyFor(x.s.olivia.memberId);
    const body = issueBody();
    expect(await x.call("issues.create", first.key, body)).toMatchObject({ status: 200 });
    await x.olivia.mutation(api.issues.deleteIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [body.issueId],
    });
    const before = await x.counts();
    const other = await x.call("issues.create", second.key, body);
    expect(other).toMatchObject({ status: 409, error: { code: "CONFLICT" } });
    expect(other.data).toBeUndefined();
    expect(await x.counts()).toEqual(before);
  });

  it("does the same on the draft path: open, published and trashed, discarded", async () => {
    const x = await setup();
    const { key } = await x.keyFor(x.s.olivia.memberId, ["read", "drafts:write"]);
    const body = issueBody();
    const first = await x.call("issues.create", key, body);
    expect(first.data).toMatchObject({ draft: true });
    expect(first.data).not.toHaveProperty("replayed");
    const open = await x.call("issues.create", key, body);
    expect(open.data).toEqual({ ...first.data, replayed: true });

    await x.olivia.mutation(api.changesets.publishChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId: first.data.changesetId,
    });
    const published = await x.call("issues.create", key, body);
    expect(published.data).toEqual({ ...first.data, replayed: true });
    await x.olivia.mutation(api.issues.deleteIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [body.issueId],
    });
    const trashed = await x.call("issues.create", key, body);
    expect(trashed.data).toEqual({ ...first.data, replayed: true, deleted: true });

    const other = issueBody();
    const draft = await x.call("issues.create", key, other);
    await x.olivia.mutation(api.changesets.discardChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId: draft.data.changesetId,
    });
    const discarded = await x.call("issues.create", key, other);
    expect(discarded.data).toEqual({ ...draft.data, replayed: true, deleted: true });
  });
});

describe("issues.update accepts parentIssueId", () => {
  const parentOf = (t: TestConvex, issueId: string) =>
    t.run(
      async (ctx) =>
        (
          await ctx.db
            .query("issues")
            .withIndex("by_logical_id", (q) => q.eq("id", issueId))
            .first()
        )?.parentIssueId,
    );

  async function twoIssues() {
    const x = await setup();
    const { key } = await x.keyFor(x.s.olivia.memberId);
    const parent = issueBody();
    const child = issueBody();
    await x.call("issues.create", key, parent);
    const created = await x.call("issues.create", key, child);
    const update = (patch: Json) =>
      x.call("issues.update", key, {
        key: created.data.key,
        operationId: newLogicalId(),
        patch,
      });
    return { x, key, parent, child, childKey: created.data.key as string, update };
  }

  it("sets and clears the parent", async () => {
    const { x, parent, child, update } = await twoIssues();
    expect(await update({ parentIssueId: parent.issueId })).toMatchObject({ status: 200 });
    expect(await parentOf(x.t, child.issueId)).toBe(parent.issueId);
    expect(await update({ parentIssueId: null })).toMatchObject({ status: 200 });
    expect(await parentOf(x.t, child.issueId)).toBeNull();
  });

  it("checks the parent as create does", async () => {
    const { x, parent, child, update } = await twoIssues();
    const refusal = (field: string) => ({
      status: 400,
      error: { code: "VALIDATION", data: { field } },
    });
    expect(await update({ parentIssueId: child.issueId })).toMatchObject(refusal("parentIssueId"));
    expect(await update({ parentIssueId: newLogicalId() })).toMatchObject(refusal("parentIssueId"));
    await x.olivia.mutation(api.issues.deleteIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [parent.issueId],
    });
    expect(await update({ parentIssueId: parent.issueId })).toMatchObject({
      status: 409,
      error: { code: "CONFLICT", data: { reason: "deleted" } },
    });
    expect(await parentOf(x.t, child.issueId)).toBeNull();
  });

  it("takes a description body as large as issues.create does", async () => {
    const { x, key, childKey } = await twoIssues();
    const text = "a".repeat(100 * 1024);
    const answer = await x.call("issues.update", key, {
      key: childKey,
      operationId: newLogicalId(),
      body: {
        operationId: newLogicalId(),
        baseRev: 0,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      },
    });
    expect(answer).toMatchObject({ status: 200, data: { bodyRev: 1 } });
  });
});
