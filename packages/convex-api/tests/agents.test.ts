import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { buildGuardedCtx, computeAgentAccess } from "../convex/lib/guard";
import { hashToken } from "../convex/lib/tokens";
import * as model from "../convex/model/agents";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  return {
    t,
    s,
    w,
    olivia: t.withIdentity(s.olivia.identity),
    alice: t.withIdentity(s.alice.identity),
    bob: t.withIdentity(s.bob.identity),
  };
}
type Client = Awaited<ReturnType<typeof setup>>["olivia"];

async function newAgent(client: Client, w: { workspaceId: string }, name = "Builder") {
  return (await client.mutation(api.agents.createAgent, { ...w, name })).agentId;
}

async function mint(
  client: Client,
  w: { workspaceId: string },
  agentId: string,
  extra: Record<string, unknown> = {},
) {
  return await client.mutation(api.agents.mintAgentKey, {
    ...w,
    agentId,
    scopes: ["read", "drafts:write"],
    ...extra,
  } as never);
}

const codeOf = async (run: () => Promise<unknown>) =>
  await run().then(
    () => null,
    (error: { data?: { code?: string; field?: string; reason?: string } }) => error.data ?? null,
  );

const keyRows = (t: TestConvex) => t.run((ctx) => ctx.db.query("agentKeys").collect());

describe("createAgent and listAgents", () => {
  it("inserts an agent in the delegator's user scope and writes no operation", async () => {
    const { t, s, w, olivia } = await setup();
    const before = await t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);
    const { agentId } = await olivia.mutation(api.agents.createAgent, { ...w, name: "  Builder " });
    const rows = await t.run((ctx) => ctx.db.query("agents").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: agentId,
      workspaceId: s.workspaceId,
      scopeKey: `user:${s.olivia.memberId}`,
      delegatingMemberId: s.olivia.memberId,
      name: "Builder",
      status: "active",
      rev: 1,
      createdBy: { kind: "member", id: s.olivia.memberId },
    });
    const after = await t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);
    expect(after).toBe(before);
    // The two indexes find it.
    const byId = await t.run((ctx) =>
      ctx.db
        .query("agents")
        .withIndex("by_logical_id", (q) => q.eq("id", agentId))
        .collect(),
    );
    const byMember = await t.run((ctx) =>
      ctx.db
        .query("agents")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("delegatingMemberId", s.olivia.memberId),
        )
        .collect(),
    );
    expect(byId).toHaveLength(1);
    expect(byMember).toHaveLength(1);
  });

  it("refuses an empty or too long name", async () => {
    const { w, olivia } = await setup();
    for (const name of ["   ", "x".repeat(61)]) {
      expect(await codeOf(() => olivia.mutation(api.agents.createAgent, { ...w, name }))).toEqual(
        expect.objectContaining({ code: "VALIDATION", field: "name" }),
      );
    }
    const ok = await olivia.mutation(api.agents.createAgent, { ...w, name: "x".repeat(60) });
    expect(ok.agentId).toBeTruthy();
  });

  it("refuses the 11th active agent of a member, but not another member's first", async () => {
    const { w, olivia, alice } = await setup();
    for (let i = 0; i < 10; i++) await newAgent(olivia, w, `A${i}`);
    expect(await codeOf(() => newAgent(olivia, w, "one too many"))).toMatchObject({
      code: "VALIDATION",
      field: "agents",
    });
    expect(await newAgent(alice, w, "Alice's")).toBeTruthy();
  });

  it("does not count an archived agent against the limit", async () => {
    const { w, olivia } = await setup();
    const first = await newAgent(olivia, w, "first");
    for (let i = 0; i < 9; i++) await newAgent(olivia, w, `A${i}`);
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId: first });
    expect(await newAgent(olivia, w, "replacement")).toBeTruthy();
  });

  it("lists only the caller's agents, any status, with the active key count", async () => {
    const { w, olivia, alice } = await setup();
    const a1 = await newAgent(olivia, w, "One");
    const a2 = await newAgent(olivia, w, "Two");
    await newAgent(alice, w, "Alice's");
    await mint(olivia, w, a1);
    const second = await mint(olivia, w, a1);
    await mint(olivia, w, a1);
    await olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId: a1, keyId: second.keyId });
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId: a2 });
    const list = await olivia.query(api.agents.listAgents, w);
    expect(list.map((a) => a.name).sort()).toEqual(["One", "Two"]);
    expect(list.find((a) => a.id === a1)).toMatchObject({ status: "active", activeKeyCount: 2 });
    expect(list.find((a) => a.id === a2)).toMatchObject({ status: "archived", activeKeyCount: 0 });
    expect(Object.keys(list[0]).sort()).toEqual(
      ["activeKeyCount", "createdAt", "id", "name", "status"].sort(),
    );
  });
});

describe("mintAgentKey (AC1)", () => {
  it("returns the key once and stores only its hash, prefix and metadata", async () => {
    const { t, s, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const before = Date.now();
    const minted = await mint(olivia, w, agentId, { label: "ci" });
    expect(minted.key).toMatch(/^rmk_[A-Za-z0-9_-]{43}$/);
    expect(minted.keyPrefix).toBe(minted.key.slice(0, 12));
    const rows = await keyRows(t);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(Object.keys(row).sort()).toEqual(
      [
        "_creationTime",
        "_id",
        "agentId",
        "createdAt",
        "expiresAt",
        "id",
        "keyHash",
        "keyPrefix",
        "label",
        "personalScope",
        "scopes",
        "workspaceId",
      ].sort(),
    );
    expect(row).toMatchObject({
      id: minted.keyId,
      agentId,
      workspaceId: s.workspaceId,
      keyHash: await hashToken(minted.key),
      keyPrefix: minted.keyPrefix,
      label: "ci",
      scopes: ["read", "drafts:write"],
      personalScope: false,
    });
    expect(JSON.stringify(row)).not.toContain(minted.key);
    expect(row.expiresAt).toBe(minted.expiresAt);
    expect(row.expiresAt!).toBeGreaterThanOrEqual(before + 90 * DAY);
    expect(row.expiresAt!).toBeLessThanOrEqual(Date.now() + 90 * DAY);
  });

  it("honours expiresInDays 30, 365 and null (no expiry)", async () => {
    const { w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const thirty = await mint(olivia, w, agentId, { expiresInDays: 30 });
    const year = await mint(olivia, w, agentId, { expiresInDays: 365 });
    const never = await mint(olivia, w, agentId, { expiresInDays: null });
    expect(thirty.expiresAt!).toBeLessThan(year.expiresAt!);
    expect(Math.round((year.expiresAt! - thirty.expiresAt!) / DAY)).toBe(335);
    expect(never.expiresAt).toBeUndefined();
  });

  it("stores absent teamIds as absent and a subset as given", async () => {
    const { t, s, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    await mint(olivia, w, agentId);
    await mint(olivia, w, agentId, { teamIds: [s.teamB], personalScope: true });
    const rows = (await keyRows(t)).sort((a, b) => a.createdAt - b.createdAt);
    expect(rows[0].teamIds).toBeUndefined();
    expect(rows[0].personalScope).toBe(false);
    expect(rows[1].teamIds).toEqual([s.teamB]);
    expect(rows[1].personalScope).toBe(true);
  });

  it("validates scopes, teamIds and label", async () => {
    const { s, w, olivia, alice } = await setup();
    const agentId = await newAgent(olivia, w);
    const aliceAgent = await newAgent(alice, w);
    const bad = async (client: Client, id: string, extra: Record<string, unknown>) =>
      await codeOf(() => mint(client, w, id, extra));
    expect(await bad(olivia, agentId, { scopes: [] })).toMatchObject({ code: "VALIDATION" });
    expect(await bad(olivia, agentId, { scopes: ["read", "read"] })).toMatchObject({
      code: "VALIDATION",
    });
    expect(await bad(olivia, agentId, { teamIds: [] })).toMatchObject({ code: "VALIDATION" });
    expect(await bad(olivia, agentId, { teamIds: ["not-a-team"] })).toMatchObject({
      code: "VALIDATION",
    });
    // Alice is in team A only: team B is outside her teams.
    expect(await bad(alice, aliceAgent, { teamIds: [s.teamA, s.teamB] })).toMatchObject({
      code: "VALIDATION",
    });
    expect(await bad(olivia, agentId, { label: "x".repeat(61) })).toMatchObject({
      code: "VALIDATION",
    });
    expect((await mint(alice, w, aliceAgent, { teamIds: [s.teamA] })).keyId).toBeTruthy();
  });

  it("refuses a 6th active key but a revoked or expired key does not count", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const keys = [];
    for (let i = 0; i < 5; i++) keys.push(await mint(olivia, w, agentId));
    expect(await codeOf(() => mint(olivia, w, agentId))).toMatchObject({
      code: "VALIDATION",
      field: "keys",
    });
    await olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId: keys[0].keyId });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_logical_id", (q) => q.eq("id", keys[1].keyId))
        .first();
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 });
    });
    await mint(olivia, w, agentId);
    await mint(olivia, w, agentId);
    expect(await codeOf(() => mint(olivia, w, agentId))).toMatchObject({ field: "keys" });
  });

  it("refuses an archived agent", async () => {
    const { w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId });
    expect(await codeOf(() => mint(olivia, w, agentId))).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("listAgentKeys and revokeAgentKey", () => {
  it("never returns the hash or the plaintext key", async () => {
    const { w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const minted = await mint(olivia, w, agentId, { label: "ci" });
    const hash = await hashToken(minted.key);
    const list = await olivia.query(api.agents.listAgentKeys, { ...w, agentId });
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0])).not.toContain("keyHash");
    expect(JSON.stringify(list)).not.toContain(hash);
    expect(JSON.stringify(list)).not.toContain(minted.key);
    expect(list[0]).toMatchObject({
      id: minted.keyId,
      keyPrefix: minted.keyPrefix,
      label: "ci",
      scopes: ["read", "drafts:write"],
      personalScope: false,
      expiresAt: minted.expiresAt,
    });
    expect(
      Object.keys(list[0]).every((k) =>
        [
          "id",
          "keyPrefix",
          "label",
          "scopes",
          "teamIds",
          "personalScope",
          "createdAt",
          "expiresAt",
          "revokedAt",
          "lastUsedAt",
        ].includes(k),
      ),
    ).toBe(true);
  });

  it("revokes idempotently and keeps the first revokedAt", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const { keyId } = await mint(olivia, w, agentId);
    await olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId });
    const first = (await keyRows(t))[0].revokedAt;
    expect(first).toBeDefined();
    await olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId });
    expect((await keyRows(t))[0].revokedAt).toBe(first);
    const list = await olivia.query(api.agents.listAgentKeys, { ...w, agentId });
    expect(list[0].revokedAt).toBe(first);
  });

  it("refuses a key that belongs to another agent of the caller", async () => {
    const { w, olivia } = await setup();
    const one = await newAgent(olivia, w, "One");
    const two = await newAgent(olivia, w, "Two");
    const { keyId } = await mint(olivia, w, two);
    expect(
      await codeOf(() => olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId: one, keyId })),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("archiveAgent", () => {
  it("archives, revokes every key in the same mutation and is idempotent", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const k1 = await mint(olivia, w, agentId);
    await mint(olivia, w, agentId);
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId });
    const agent = (await t.run((ctx) => ctx.db.query("agents").collect()))[0];
    expect(agent).toMatchObject({ status: "archived", rev: 2 });
    expect(agent.archivedAt).toBeDefined();
    expect((await keyRows(t)).every((row) => row.revokedAt !== undefined)).toBe(true);
    const keyHash = await hashToken(k1.key);
    await expect(
      t.run((ctx) => computeAgentAccess(ctx.db, keyHash, Date.now())),
    ).rejects.toMatchObject({ data: { code: "UNAUTHENTICATED" } });
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId });
    const again = (await t.run((ctx) => ctx.db.query("agents").collect()))[0];
    expect(again).toMatchObject({ status: "archived", rev: 2, archivedAt: agent.archivedAt });
  });
});

describe("AC3: a key stops resolving", () => {
  async function resolves(t: TestConvex, key: string) {
    const keyHash = await hashToken(key);
    const direct = await codeOf(() =>
      t.run((ctx) => computeAgentAccess(ctx.db, keyHash, Date.now())),
    );
    const viaCtx = await codeOf(() => runAsAgent(t, keyHash, async () => null));
    expect(viaCtx).toEqual(direct);
    return direct;
  }

  it("a live key resolves", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const { key } = await mint(olivia, w, agentId);
    expect(await resolves(t, key)).toBeNull();
  });

  it("a revoked key is UNAUTHENTICATED", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const { key, keyId } = await mint(olivia, w, agentId);
    await olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId });
    expect(await resolves(t, key)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("an expired key is UNAUTHENTICATED", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const { key } = await mint(olivia, w, agentId);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("agentKeys").collect())[0];
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect(await resolves(t, key)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("an archived agent is UNAUTHENTICATED", async () => {
    const { t, w, olivia } = await setup();
    const agentId = await newAgent(olivia, w);
    const { key } = await mint(olivia, w, agentId);
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId });
    expect(await resolves(t, key)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("suspending the delegator revokes every key of every agent, and reactivating does not restore them", async () => {
    const { t, s, w, olivia, bob } = await setup();
    const a1 = await newAgent(bob, w, "One");
    const a2 = await newAgent(bob, w, "Two");
    const other = await newAgent(olivia, w, "Olivia's");
    const keys = [await mint(bob, w, a1), await mint(bob, w, a1), await mint(bob, w, a2)];
    const oliviasKey = await mint(olivia, w, other);
    for (const k of keys) expect(await resolves(t, k.key)).toBeNull();

    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    const rows = await keyRows(t);
    for (const row of rows.filter((r) => r.id !== oliviasKey.keyId)) {
      expect(row.revokedAt).toBeDefined();
    }
    expect(rows.find((r) => r.id === oliviasKey.keyId)?.revokedAt).toBeUndefined();
    for (const k of keys)
      expect(await resolves(t, k.key)).toMatchObject({ code: "UNAUTHENTICATED" });

    await olivia.mutation(api.members.reactivateMember, { ...w, memberId: s.bob.memberId });
    for (const k of keys)
      expect(await resolves(t, k.key)).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await resolves(t, oliviasKey.key)).toBeNull();
  });

  it("removing the delegator revokes every key of their agents", async () => {
    const { t, s, w, olivia, alice } = await setup();
    const agentId = await newAgent(alice, w);
    const { key } = await mint(alice, w, agentId);
    expect(await resolves(t, key)).toBeNull();
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.alice.memberId });
    expect((await keyRows(t)).every((r) => r.revokedAt !== undefined)).toBe(true);
    expect(await resolves(t, key)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("revokeAgentKeysOfMember returns how many keys it revoked and skips the already revoked", async () => {
    const { t, s, w, bob } = await setup();
    const agentId = await newAgent(bob, w);
    const k1 = await mint(bob, w, agentId);
    await mint(bob, w, agentId);
    await bob.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId: k1.keyId });
    const count = await t.run(async (ctx) => {
      const identity = {
        tokenIdentifier: s.olivia.identity.tokenIdentifier,
        email: s.olivia.identity.email,
        name: null,
      };
      const { sys } = await buildGuardedCtx(ctx, identity, s.workspaceId);
      return await sys.revokeAgentKeysOfMember(s.bob.memberId);
    });
    expect(count).toBe(1);
  });
});

describe("AC5: only a member, only the owner of the agent", () => {
  it("an agent Access cannot mint a key", async () => {
    const { t, s } = await setup();
    const { agentId, keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
    });
    const outcome = await runAsAgent(t, keyHash, async (ctx) => {
      try {
        await model.mintAgentKey(ctx, ctx.access, { agentId, scopes: ["read"] });
        return "did not throw";
      } catch (error) {
        return (error as { data?: unknown }).data;
      }
    });
    expect(outcome).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
  });

  it("a member cannot archive, mint for, list or revoke another member's agent, and learns nothing", async () => {
    const { t, w, olivia, bob } = await setup();
    const agentId = await newAgent(bob, w);
    const { keyId } = await mint(bob, w, agentId);
    const notFound = { code: "NOT_FOUND" };
    expect(await codeOf(() => mint(olivia, w, agentId))).toMatchObject(notFound);
    expect(
      await codeOf(() => olivia.query(api.agents.listAgentKeys, { ...w, agentId })),
    ).toMatchObject(notFound);
    expect(
      await codeOf(() => olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId })),
    ).toMatchObject(notFound);
    expect(
      await codeOf(() => olivia.mutation(api.agents.archiveAgent, { ...w, agentId })),
    ).toMatchObject(notFound);
    // The same answer for an id that does not exist.
    expect(await codeOf(() => mint(olivia, w, "01900000-0000-7000-8000-0000000000ff"))).toEqual(
      await codeOf(() => mint(olivia, w, agentId)),
    );
    expect(await olivia.query(api.agents.listAgents, w)).toEqual([]);
    expect((await keyRows(t))[0].revokedAt).toBeUndefined();
  });
});
