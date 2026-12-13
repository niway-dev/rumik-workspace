import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_TABLES, ROOT_KINDS, toLogicalRow } from "../convex/lib/rootKinds";
import {
  AGENT_KEY_PATTERN,
  AGENT_KEY_PREFIX,
  agentKeyPrefix,
  hashToken,
  newAgentKey,
} from "../convex/lib/tokens";
import { feedSetup } from "./feed";
import { newTest, seedWorkspace } from "./helpers";

const SYSTEM = { kind: "system", id: "system" } as const;
const rootRow = { rev: 1, createdAt: 1, updatedAt: 1, createdBy: SYSTEM };

describe("agent keys", () => {
  it("newAgentKey is rmk_ plus 43 URL-safe characters and unique", () => {
    const key = newAgentKey();
    expect(AGENT_KEY_PREFIX).toBe("rmk_");
    expect(key).toHaveLength(47);
    expect(key.startsWith("rmk_")).toBe(true);
    expect(key).toMatch(AGENT_KEY_PATTERN);
    expect(newAgentKey()).not.toBe(key);
  });

  it("AGENT_KEY_PATTERN rejects anything that is not a whole key", () => {
    const key = newAgentKey();
    expect(AGENT_KEY_PATTERN.test(key.slice(1))).toBe(false);
    expect(AGENT_KEY_PATTERN.test(`${key}x`)).toBe(false);
    expect(AGENT_KEY_PATTERN.test(`${key} `)).toBe(false);
    expect(AGENT_KEY_PATTERN.test(`xxx_${key.slice(4)}`)).toBe(false);
    expect(AGENT_KEY_PATTERN.test(`rmk_${"a".repeat(42)}!`)).toBe(false);
  });

  it("agentKeyPrefix is the first 12 characters", async () => {
    const key = newAgentKey();
    expect(agentKeyPrefix(key)).toBe(key.slice(0, 12));
    expect(agentKeyPrefix(key)).toHaveLength(12);
    expect(await hashToken(key)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("agent tables", () => {
  it("stores and indexes agents, agentKeys and issueLeases rows", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const agentId = newLogicalId();
    const keyId = newLogicalId();
    const leaseId = newLogicalId();
    const issueId = newLogicalId();

    await t.run(async (ctx) => {
      await ctx.db.insert("agents", {
        ...rootRow,
        id: agentId,
        workspaceId: s.workspaceId,
        scopeKey: `user:${s.alice.memberId}`,
        delegatingMemberId: s.alice.memberId,
        name: "Reviewer",
        status: "active",
      });
      await ctx.db.insert("agentKeys", {
        id: keyId,
        workspaceId: s.workspaceId,
        agentId,
        keyHash: "hash-1",
        keyPrefix: "rmk_abcdefgh",
        scopes: ["read", "drafts:write", "publish", "lease"],
        personalScope: false,
        createdAt: 1,
      });
      await ctx.db.insert("issueLeases", {
        ...rootRow,
        id: leaseId,
        workspaceId: s.workspaceId,
        scopeKey: `team:${s.teamA}`,
        issueId,
        holder: {
          agentId,
          agentName: "Reviewer",
          onBehalfOfMemberId: s.alice.memberId,
          claimedAt: 1,
          expiresAt: 2,
          runUrl: "https://x.test/run",
        },
        tokenHash: "secret",
      });
    });

    const found = await t.run(async (ctx) => ({
      agentById: await ctx.db
        .query("agents")
        .withIndex("by_logical_id", (q) => q.eq("id", agentId))
        .first(),
      agentByMember: await ctx.db
        .query("agents")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("delegatingMemberId", s.alice.memberId),
        )
        .collect(),
      keyByHash: await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", "hash-1"))
        .first(),
      keyById: await ctx.db
        .query("agentKeys")
        .withIndex("by_logical_id", (q) => q.eq("id", keyId))
        .first(),
      keysByAgent: await ctx.db
        .query("agentKeys")
        .withIndex("by_ws_agent", (q) => q.eq("workspaceId", s.workspaceId).eq("agentId", agentId))
        .collect(),
      leaseById: await ctx.db
        .query("issueLeases")
        .withIndex("by_logical_id", (q) => q.eq("id", leaseId))
        .first(),
      leaseByIssue: await ctx.db
        .query("issueLeases")
        .withIndex("by_issue", (q) => q.eq("workspaceId", s.workspaceId).eq("issueId", issueId))
        .first(),
      leasesByScope: await ctx.db
        .query("issueLeases")
        .withIndex("by_ws_scope", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("scopeKey", `team:${s.teamA}`),
        )
        .collect(),
    }));
    expect(found.agentById?.name).toBe("Reviewer");
    expect(found.agentByMember).toHaveLength(1);
    expect(found.keyByHash?.id).toBe(keyId);
    expect(found.keyById?.keyPrefix).toBe("rmk_abcdefgh");
    expect(found.keysByAgent).toHaveLength(1);
    expect(found.leaseById?.issueId).toBe(issueId);
    expect(found.leaseByIssue?.id).toBe(leaseId);
    expect(found.leasesByScope).toHaveLength(1);
  });

  it("registers issueLease as a root kind and a team bootstrap table, and agents as neither", () => {
    expect(ROOT_KINDS.issueLease).toEqual({ table: "issueLeases" });
    expect(BOOTSTRAP_TABLES.team).toContain("issueLeases");
    expect(Object.values(ROOT_KINDS).map((kind) => kind.table)).not.toContain("agents");
    for (const tables of Object.values(BOOTSTRAP_TABLES)) {
      expect(tables).not.toContain("agents" as never);
      expect(tables).not.toContain("agentKeys" as never);
    }
  });
});

describe("toLogicalRow for issueLeases", () => {
  it("strips tokenHash and expireJobId, also from a partial patch", () => {
    const row = {
      _id: "x",
      _creationTime: 1,
      id: "l",
      issueId: "i",
      holder: { agentId: "a", expiresAt: 5 },
      tokenHash: "secret",
      expireJobId: "job",
    };
    expect(toLogicalRow("issueLeases", row)).toEqual({
      id: "l",
      issueId: "i",
      holder: { agentId: "a", expiresAt: 5 },
    });
    expect(toLogicalRow("issueLeases", { tokenHash: "secret", rev: 3 })).toEqual({ rev: 3 });
    expect(toLogicalRow("issueLeases", { expireJobId: "job", holder: null })).toEqual({
      holder: null,
    });
  });

  it("does not strip those names from another table", () => {
    expect(toLogicalRow("issues", { id: "i", tokenHash: "kept" })).toEqual({
      id: "i",
      tokenHash: "kept",
    });
  });
});

describe("bootstrapScope with leases", () => {
  it("returns the issueLeases rows of a team scope without the server-only fields", async () => {
    const { t, s, as, olivia, bootstrapAll, issue } = await feedSetup();
    const issueId = await issue(olivia, s.teamA, { title: "leased" });
    const leaseId = newLogicalId();
    await t.run(async (ctx) => {
      await ctx.db.insert("issueLeases", {
        ...rootRow,
        id: leaseId,
        workspaceId: s.workspaceId,
        scopeKey: `team:${s.teamA}`,
        issueId,
        holder: {
          agentId: "agent-1",
          agentName: "Reviewer",
          onBehalfOfMemberId: s.olivia.memberId,
          claimedAt: 1,
          expiresAt: 5,
        },
        tokenHash: "secret-token-hash",
      });
    });

    const team = await bootstrapAll(as(s.alice), `team:${s.teamA}`);
    const leases = team.rows.filter((entry) => entry.table === "issueLeases");
    expect(leases).toHaveLength(1);
    expect(leases[0]!.row).toMatchObject({ id: leaseId, issueId, holder: { agentId: "agent-1" } });
    expect(leases[0]!.row).not.toHaveProperty("tokenHash");
    expect(leases[0]!.row).not.toHaveProperty("expireJobId");
    expect(JSON.stringify(team.rows)).not.toContain("secret-token-hash");
  });
});
