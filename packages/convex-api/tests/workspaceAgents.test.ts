import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { listWorkspaceAgents } from "../convex/model/agents";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { feedSetup } from "./feed";
import { identityFor } from "./helpers";
import { agentKeyPrefix, hashToken, newAgentKey } from "../convex/lib/tokens";

/** AC6: `agents:listWorkspaceAgents`, the live agents of the workspace and the teams they act in. */

const DAY = 24 * 60 * 60 * 1000;
type Setup = Awaited<ReturnType<typeof feedSetup>>;

const list = (x: Setup, who: { identity: ReturnType<typeof identityFor> }) =>
  x.as(who).query(api.agents.listWorkspaceAgents, x.w);
const byAgent = (rows: Awaited<ReturnType<typeof list>>, id: string) =>
  rows.find((row) => row.id === id);

/** A second key for an agent seeded by `seedAgent`. */
async function addKey(
  x: Setup,
  agentId: string,
  opts: { teamIds?: string[]; expiresAt?: number; revokedAt?: number },
) {
  const key = newAgentKey();
  const keyHash = await hashToken(key);
  await x.t.run((ctx) =>
    ctx.db.insert("agentKeys", {
      id: newLogicalId(),
      workspaceId: x.s.workspaceId,
      agentId,
      keyHash,
      keyPrefix: agentKeyPrefix(key),
      scopes: ["read"],
      personalScope: false,
      createdAt: Date.now(),
      ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
      ...(opts.expiresAt === undefined ? {} : { expiresAt: opts.expiresAt }),
      ...(opts.revokedAt === undefined ? {} : { revokedAt: opts.revokedAt }),
    }),
  );
}

describe("agents:listWorkspaceAgents", () => {
  it("returns exactly id, name, status, delegatingMemberId and teamIds, and nothing of the keys", async () => {
    const x = await feedSetup();
    const { t, s } = x;
    const bobAgent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      name: "Bob's bot",
    });
    // Every member reads it, not only the delegator.
    for (const who of [s.alice, s.carol, s.bob, s.olivia]) {
      const rows = await list(x, who);
      expect(rows).toEqual([
        {
          id: bobAgent.agentId,
          name: "Bob's bot",
          status: "active",
          delegatingMemberId: s.bob.memberId,
          teamIds: [s.teamA, s.teamB].sort(),
        },
      ]);
      const text = JSON.stringify(rows);
      for (const secret of [bobAgent.keyId, bobAgent.keyHash, "rmk_", "lastUsedAt", "scopes"]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it("a restricted key cuts the teams, to the ones the delegator is still in", async () => {
    const x = await feedSetup();
    const { s } = x;
    const restricted = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      teamIds: [s.teamA, newLogicalId()], // a team Bob is not in adds nothing
    });
    expect(byAgent(await list(x, s.alice), restricted.agentId)!.teamIds).toEqual([s.teamA]);
  });

  it("an expired or revoked key adds no team; the agent is still listed", async () => {
    const x = await feedSetup();
    const { s } = x;
    const expired = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      expiresAt: Date.now() - DAY,
    });
    const revoked = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      revokedAt: Date.now() - DAY,
    });
    const mixed = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      teamIds: [s.teamA],
    });
    await addKey(x, mixed.agentId, { revokedAt: Date.now() - DAY }); // unrestricted but revoked
    await addKey(x, mixed.agentId, { expiresAt: Date.now() + DAY, teamIds: [s.teamB] });

    const rows = await list(x, s.alice);
    expect(byAgent(rows, expired.agentId)!.teamIds).toEqual([]);
    expect(byAgent(rows, revoked.agentId)!.teamIds).toEqual([]);
    // The union of the live keys: A from the first, B from the second.
    expect(byAgent(rows, mixed.agentId)!.teamIds).toEqual([s.teamA, s.teamB].sort());
  });

  it("follows the delegator's memberships: a team they left disappears, one they joined appears", async () => {
    const x = await feedSetup();
    const { s, w, olivia } = x;
    const unrestricted = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });
    const restricted = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      teamIds: [s.teamA, s.teamB],
    });
    // Alice joins B after both keys were minted: the unrestricted key reaches it, the restricted one too (it names B).
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    let rows = await list(x, s.carol);
    expect(byAgent(rows, unrestricted.agentId)!.teamIds).toEqual([s.teamA, s.teamB].sort());
    expect(byAgent(rows, restricted.agentId)!.teamIds).toEqual([s.teamA, s.teamB].sort());

    // She leaves A: the raw key `teamIds` still names A, the effective teams do not.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });
    rows = await list(x, s.carol);
    expect(byAgent(rows, unrestricted.agentId)!.teamIds).toEqual([s.teamB]);
    expect(byAgent(rows, restricted.agentId)!.teamIds).toEqual([s.teamB]);

    // A restricted key minted for [A] only does not reach B when she joins it later.
    const onlyA = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      teamIds: [s.teamA],
    });
    expect(byAgent(await list(x, s.carol), onlyA.agentId)!.teamIds).toEqual([]);
  });

  it("lists other delegators' agents, never an archived one or one of a suspended or removed member", async () => {
    const x = await feedSetup();
    const { s, w, olivia } = x;
    const mine = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.olivia.memberId });
    const archived = await seedAgent(x.t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      status: "archived",
    });
    const alices = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.alice.memberId });
    const bobs = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.bob.memberId });
    const carols = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.carol.memberId });

    let ids = (await list(x, s.alice)).map((row) => row.id);
    expect(ids.sort()).toEqual([mine.agentId, alices.agentId, bobs.agentId, carols.agentId].sort());
    expect(ids).not.toContain(archived.agentId);

    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.carol.memberId });
    ids = (await list(x, s.alice)).map((row) => row.id);
    expect(ids.sort()).toEqual([mine.agentId, alices.agentId].sort());
    // An agent with no key is listed with no team.
    expect((await list(x, s.alice)).every((row) => Array.isArray(row.teamIds))).toBe(true);
  });

  it("never lists another workspace's agents", async () => {
    const x = await feedSetup();
    const { t, s } = x;
    const stranger = t.withIdentity(identityFor("stranger@example.com"));
    const other = await stranger.mutation(api.workspaces.createWorkspace, {
      name: "Elsewhere",
      slug: "elsewhere",
      issuePrefix: "ELS",
      timezone: "UTC",
      displayName: "Stranger",
      firstTeam: { name: "Other", key: "OTH" },
    });
    const otherMember = await t.run(
      async (ctx) =>
        (await ctx.db.query("members").collect()).find((m) => m.workspaceId === other.workspaceId)!,
    );
    const foreign = await seedAgent(t, {
      workspaceId: other.workspaceId,
      memberId: otherMember.id,
    });
    const here = await seedAgent(t, { workspaceId: s.workspaceId, memberId: s.alice.memberId });

    expect((await list(x, s.alice)).map((row) => row.id)).toEqual([here.agentId]);
    const there = await stranger.query(api.agents.listWorkspaceAgents, {
      workspaceId: other.workspaceId,
    });
    expect(there.map((row) => row.id)).toEqual([foreign.agentId]);
  });

  it("refuses an agent key and a suspended member", async () => {
    const x = await feedSetup();
    const { s, w, olivia } = x;
    const agent = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.alice.memberId });
    await expect(
      runAsAgent(x.t, agent.keyHash, (ctx) => listWorkspaceAgents(ctx, ctx.access)),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    await expect(list(x, s.bob)).rejects.toMatchObject({ data: { code: "MEMBER_REVOKED" } });
  });

  it("leaves the agents policy as it is: another member still cannot read the row or its keys", async () => {
    const x = await feedSetup();
    const { s, w, as } = x;
    const agent = await seedAgent(x.t, { workspaceId: s.workspaceId, memberId: s.bob.memberId });
    expect(await as(s.alice).query(api.agents.listAgents, w)).toEqual([]);
    await expect(
      as(s.alice).query(api.agents.listAgentKeys, { ...w, agentId: agent.agentId }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });
});
