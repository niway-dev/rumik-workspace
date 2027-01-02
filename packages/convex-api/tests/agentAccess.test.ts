import { newLogicalId } from "@rumik/domain/scope";
import { anyApi } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { agentMutation, agentQuery } from "../convex/lib/agentGuard";
import { computeAgentAccess } from "../convex/lib/guard";
import schema from "../convex/schema";
import { createChangeset, appendChangesetOp, publishChangeset } from "../convex/model/changesets";
import {
  applyIssueArchive,
  applyIssueCreate,
  applyIssueUpdate,
  archiveIssue,
  createIssue,
  operationMeta,
  updateIssue,
} from "../convex/model/issues";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { insertTeamMember, modules, newTest, seedWorkspace, type TestConvex } from "./helpers";

const sorted = (set: ReadonlySet<string>) => [...set].sort();

/** The code of the `appError` a callback throws, `"bare"` for any other error, `null` when it does not throw. */
async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? "bare";
  }
}
async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: { code?: string; reason?: string } }).data ?? null;
  }
}

/** Olivia (owner, A and B), Alice (A), Bob (A and B), Carol (admin), plus Carol in team A only and one issue in A and one in B. */
async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  await insertTeamMember(t, {
    id: newLogicalId(),
    workspaceId: s.workspaceId,
    teamId: s.teamA,
    memberId: s.carol.memberId,
  });
  const issueIn = async (teamId: string, title: string) =>
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId,
      title,
    });
  const issueA = await issueIn(s.teamA, "In A");
  const issueB = await issueIn(s.teamB, "In B");
  return { t, s, w, olivia, issueA, issueB };
}

async function accessOf(t: TestConvex, keyHash: string, now = Date.now(), source?: "cli" | "mcp") {
  return await t.run(async (ctx) => {
    const {
      readableScopes,
      writableScopes,
      teamIds,
      leadTeamIds,
      workflowTeamIds,
      structureTeamIds,
      ...rest
    } = await computeAgentAccess(ctx.db, keyHash, now, source);
    return {
      ...rest,
      readableScopes: sorted(readableScopes),
      writableScopes: sorted(writableScopes),
      teamIds: sorted(teamIds),
      leadTeamIds: sorted(leadTeamIds),
      workflowTeamIds: sorted(workflowTeamIds),
      structureTeamIds: sorted(structureTeamIds),
    };
  });
}

describe("computeAgentAccess", () => {
  it("resolves the delegator's memberships with no admin powers", async () => {
    const { t, s } = await setup();
    const { agentId, keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.carol.memberId,
      scopes: ["read", "publish"],
      personalScope: true,
    });
    const access = await accessOf(t, keyHash);

    expect(access).toMatchObject({
      workspaceId: s.workspaceId,
      actor: { kind: "agent", id: agentId },
      onBehalfOf: { kind: "member", id: s.carol.memberId },
      isAdmin: false,
      isOwner: false,
      leadTeamIds: [],
      workflowTeamIds: [],
      teamIds: [s.teamA],
      accessVersion: 1,
      agentKey: { scopes: ["read", "publish"], personalScope: true },
    });
    expect(access.member).toMatchObject({ id: s.carol.memberId, role: "admin" });
    expect(access.readableScopes).toEqual(
      ["ws", `team:${s.teamA}`, `user:${s.carol.memberId}`].sort(),
    );
    expect(access.writableScopes).toEqual([`team:${s.teamA}`, `user:${s.carol.memberId}`].sort());
  });

  it("an owner's agent never leads a team", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
    });
    const access = await accessOf(t, keyHash);
    expect(access).toMatchObject({
      isAdmin: false,
      isOwner: false,
      leadTeamIds: [],
      workflowTeamIds: [],
    });
    expect(access.teamIds).toEqual([s.teamA, s.teamB].sort());
  });

  it("the key's teamIds cut the delegator's teams down", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      teamIds: [s.teamA],
    });
    const access = await accessOf(t, keyHash);
    expect(access.teamIds).toEqual([s.teamA]);
    expect(access.readableScopes).not.toContain(`team:${s.teamB}`);
    expect(access.writableScopes).not.toContain(`team:${s.teamB}`);
  });

  it("a team the delegator is not in stays out even when the key lists it", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      teamIds: [s.teamA, s.teamB],
    });
    expect((await accessOf(t, keyHash)).teamIds).toEqual([s.teamA]);
  });

  it("carries the request's source and defaults an agent to cli", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });
    expect((await accessOf(t, keyHash, Date.now(), "mcp")).source).toBe("mcp");
    expect((await accessOf(t, keyHash)).source).toBe("cli");
  });

  it("an admin delegator in team A only reads no row of team B", async () => {
    const { t, s, issueA, issueB } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.carol.memberId,
    });
    await runAsAgent(t, keyHash, async ({ db, rawDb }) => {
      expect((await db.query("issues").collect()).map((row) => row.title)).toEqual(["In A"]);
      const rowB = await rawDb
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueB.issueId))
        .first();
      expect(rowB).not.toBeNull();
      expect(await db.get(rowB!._id)).toBeNull();
      const rowA = await rawDb
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueA.issueId))
        .first();
      expect(await db.get(rowA!._id)).not.toBeNull();
    });
  });

  it("a key with teamIds [A] cannot read team B although the delegator is in B", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      teamIds: [s.teamA],
    });
    await runAsAgent(t, keyHash, async ({ db }) => {
      expect((await db.query("issues").collect()).map((row) => row.title)).toEqual(["In A"]);
    });
    const open = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
    });
    await runAsAgent(t, open.keyHash, async ({ db }) => {
      expect((await db.query("issues").collect()).map((row) => row.title).sort()).toEqual([
        "In A",
        "In B",
      ]);
    });
  });

  it("refuses a missing, revoked, expired or archived-agent key as UNAUTHENTICATED", async () => {
    const { t, s } = await setup();
    const base = { workspaceId: s.workspaceId, memberId: s.alice.memberId };
    const now = Date.now();
    const revoked = await seedAgent(t, { ...base, revokedAt: now - 1 });
    const expired = await seedAgent(t, { ...base, expiresAt: now - 1 });
    const expiresNow = await seedAgent(t, { ...base, expiresAt: now });
    const archived = await seedAgent(t, { ...base, status: "archived" });
    const live = await seedAgent(t, { ...base, expiresAt: now + 60_000 });

    const attempt = (keyHash: string) => codeOf(() => accessOf(t, keyHash, now));
    expect(await attempt("0".repeat(64))).toBe("UNAUTHENTICATED");
    expect(await attempt(revoked.keyHash)).toBe("UNAUTHENTICATED");
    expect(await attempt(expired.keyHash)).toBe("UNAUTHENTICATED");
    expect(await attempt(expiresNow.keyHash)).toBe("UNAUTHENTICATED");
    expect(await attempt(archived.keyHash)).toBe("UNAUTHENTICATED");
    expect(await attempt(live.keyHash)).toBeNull();
  });

  it("a suspended or removed delegator is MEMBER_REVOKED", async () => {
    const { t, s } = await setup();
    for (const status of ["suspended", "removed"] as const) {
      const { keyHash } = await seedAgent(t, {
        workspaceId: s.workspaceId,
        memberId: s.alice.memberId,
      });
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query("members")
          .withIndex("by_logical_id", (q) => q.eq("id", s.alice.memberId))
          .first();
        await ctx.db.patch(row!._id, { status });
      });
      expect(await codeOf(() => accessOf(t, keyHash))).toBe("MEMBER_REVOKED");
    }
  });

  it("an archived teamMembers row no longer counts", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
    });
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", s.bob.memberId),
        )
        .collect();
      const rowB = rows.find((row) => row.teamId === s.teamB)!;
      await ctx.db.patch(rowB._id, { archivedAt: Date.now() });
    });
    expect((await accessOf(t, keyHash)).teamIds).toEqual([s.teamA]);
  });
});

describe("changesets and ops under an agent", () => {
  /** Bob's own changeset (with one op) and the agent's own changeset (with one op), in Bob's `user:` scope. */
  async function seedDrafts(personalScope: boolean) {
    const x = await setup();
    const { t, s, w } = x;
    const bob = t.withIdentity(s.bob.identity);
    const memberChangesetId = newLogicalId();
    await bob.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId: memberChangesetId,
      name: "Bob's draft",
    });
    const opTargetId = newLogicalId();
    const opBody = (targetId: string) => ({
      opType: "create",
      targetKind: "issue",
      targetId,
      targetScopeKey: `team:${s.teamA}`,
      patch: { issueId: targetId, teamId: s.teamA, title: "Drafted" },
    });
    await bob.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: newLogicalId(),
      changesetId: memberChangesetId,
      op: opBody(opTargetId) as never,
    });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      personalScope,
    });
    const agentChangesetId = newLogicalId();
    await runAsAgent(
      t,
      agent.keyHash,
      async ({ db, sys, access }) => {
        const ctx = { db, sys };
        await createChangeset(ctx, access, {
          operationId: newLogicalId(),
          changesetId: agentChangesetId,
          name: "Agent draft",
        });
        await appendChangesetOp(ctx, access, {
          operationId: newLogicalId(),
          changesetId: agentChangesetId,
          op: opBody(newLogicalId()),
        });
      },
      "mcp",
    );
    return { ...x, agent, memberChangesetId, agentChangesetId };
  }

  it("records the changeset's createdBy on each op", async () => {
    const { t, agent, agentChangesetId, memberChangesetId, s } = await seedDrafts(false);
    const ops = await t.run((ctx) => ctx.db.query("changesetOps").collect());
    expect(ops).toHaveLength(2);
    const byChangeset = (id: string) => ops.find((op) => op.changesetId === id);
    expect(byChangeset(agentChangesetId)?.createdBy).toEqual({
      kind: "agent",
      id: agent.agentId,
    });
    expect(byChangeset(memberChangesetId)?.createdBy).toEqual({
      kind: "member",
      id: s.bob.memberId,
    });
  });

  it("with personalScope off the agent reads only what it created", async () => {
    const { t, agent, agentChangesetId } = await seedDrafts(false);
    await runAsAgent(t, agent.keyHash, async ({ db }) => {
      const sets = await db.query("changesets").collect();
      expect(sets.map((row) => row.id)).toEqual([agentChangesetId]);
      const ops = await db.query("changesetOps").collect();
      expect(ops.map((row) => row.changesetId)).toEqual([agentChangesetId]);
    });
  });

  it("with personalScope on the agent also reads the delegator's drafts", async () => {
    const { t, agent, agentChangesetId, memberChangesetId } = await seedDrafts(true);
    await runAsAgent(t, agent.keyHash, async ({ db }) => {
      const sets = await db.query("changesets").collect();
      expect(sets.map((row) => row.id).sort()).toEqual(
        [agentChangesetId, memberChangesetId].sort(),
      );
      expect(await db.query("changesetOps").collect()).toHaveLength(2);
    });
  });

  it.each([false, true])(
    "an insert or patch of a row the agent did not create is FORBIDDEN (personalScope %s)",
    async (personalScope) => {
      const { t, s, agent, memberChangesetId } = await seedDrafts(personalScope);
      await runAsAgent(t, agent.keyHash, async ({ db, rawDb, access }) => {
        const scope = `user:${s.bob.memberId}`;
        const memberSet = (await rawDb
          .query("changesets")
          .withIndex("by_logical_id", (q) => q.eq("id", memberChangesetId))
          .first())!;
        const memberOp = (await rawDb
          .query("changesetOps")
          .withIndex("by_changeset_seq", (q) => q.eq("changesetId", memberChangesetId))
          .first())!;
        const now = Date.now();
        const { _id, _creationTime, ...setFields } = memberSet;
        const { _id: opId, _creationTime: opTime, ...opFields } = memberOp;
        void _id;
        void _creationTime;
        void opId;
        void opTime;

        // convex-helpers answers a patch of a row the agent cannot read with a bare error; one it
        // can read (personalScope on) is `FORBIDDEN` with the agent reason. Both leave the row alone.
        const patchCode = personalScope ? "FORBIDDEN" : "bare";
        expect(await codeOf(() => db.patch(memberSet._id, { name: "hijacked" }))).toBe(patchCode);
        expect(await codeOf(() => db.patch(memberOp._id, { seq: 99 }))).toBe(patchCode);
        expect((await rawDb.get(memberSet._id))?.name).toBe("Bob's draft");
        expect((await rawDb.get(memberOp._id))?.seq).toBe(1);
        // Rows stamped with someone else or with nobody (legacy) are refused too.
        expect(
          await codeOf(() =>
            db.insert("changesets", { ...setFields, id: newLogicalId(), createdAt: now }),
          ),
        ).toBe("FORBIDDEN");
        expect(
          await codeOf(() =>
            db.insert("changesetOps", { ...opFields, id: newLogicalId(), createdAt: now }),
          ),
        ).toBe("FORBIDDEN");
        const { createdBy: _legacy, ...legacyOp } = opFields;
        void _legacy;
        expect(
          await codeOf(() => db.insert("changesetOps", { ...legacyOp, id: newLogicalId() })),
        ).toBe("FORBIDDEN");
        if (personalScope) {
          expect(await errorOf(() => db.patch(memberSet._id, { name: "x" }))).toMatchObject({
            code: "FORBIDDEN",
            reason: "agent",
          });
        }
        // Its own scope rule still holds: the agent's writable scopes include only the delegator's.
        expect(access.writableScopes.has(scope)).toBe(true);
      });
    },
  );

  it("a legacy op without createdBy is neither readable nor writable by an agent", async () => {
    const { t, s, agent, memberChangesetId } = await seedDrafts(true);
    const legacyId = await t.run(async (ctx) => {
      const op = (await ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_seq", (q) => q.eq("changesetId", memberChangesetId))
        .first())!;
      const { _id, _creationTime, createdBy, ...rest } = op;
      void _id;
      void _creationTime;
      void createdBy;
      const id = newLogicalId();
      await ctx.db.insert("changesetOps", { ...rest, id, seq: 50 });
      return id;
    });
    await runAsAgent(t, agent.keyHash, async ({ db, rawDb }) => {
      const ops = await db.query("changesetOps").collect();
      expect(ops.some((op) => op.id === legacyId)).toBe(false);
      const row = (await rawDb
        .query("changesetOps")
        .withIndex("by_logical_id", (q) => q.eq("id", legacyId))
        .first())!;
      // Unreadable even with personalScope on, so the patch is refused before the write rule runs.
      expect(await codeOf(() => db.patch(row._id, { seq: 51 }))).toBe("bare");
      expect((await rawDb.get(row._id))?.seq).toBe(50);
    });
    // A member still reads it.
    const bob = t.withIdentity(s.bob.identity);
    const mine = await bob.query(api.changesets.getChangeset, {
      workspaceId: s.workspaceId,
      changesetId: memberChangesetId,
    });
    expect(mine?.ops.some((op) => op.id === legacyId)).toBe(true);
  });

  it.each([false, true])(
    "an agent cannot append to or publish a draft it did not create (personalScope %s)",
    async (personalScope) => {
      const { t, s, agent, memberChangesetId } = await seedDrafts(personalScope);
      // Unreadable (off) looks like a missing changeset; readable (on) is refused as not its own.
      const refused = personalScope ? "FORBIDDEN" : "NOT_FOUND";
      await runAsAgent(t, agent.keyHash, async ({ db, sys, access }) => {
        const target = newLogicalId();
        expect(
          await codeOf(() =>
            appendChangesetOp({ db, sys }, access, {
              operationId: newLogicalId(),
              changesetId: memberChangesetId,
              op: {
                opType: "create",
                targetKind: "issue",
                targetId: target,
                targetScopeKey: `team:${s.teamA}`,
                patch: { issueId: target, teamId: s.teamA, title: "Nope" },
              },
            }),
          ),
        ).toBe(refused);
        expect(
          await codeOf(() =>
            publishChangeset({ db, sys }, access, {
              operationId: newLogicalId(),
              changesetId: memberChangesetId,
            }),
          ),
        ).toBe(refused);
      });
    },
  );

  it("a member keeps today's behaviour on changesets", async () => {
    const { t, s, w } = await seedDrafts(false);
    const bob = t.withIdentity(s.bob.identity);
    const sets = await bob.query(api.changesets.listMyChangesets, w);
    // Bob owns both: the agent's changeset has Bob as owner and is readable in his scope.
    expect(sets.map((row) => row.name).sort()).toEqual(["Agent draft", "Bob's draft"]);
  });

  it("createChangeset takes its source from an agent request, a member keeps its choice", async () => {
    const { t, s, w, agentChangesetId } = await seedDrafts(false);
    const agentRow = await t.run(async (ctx) =>
      ctx.db
        .query("changesets")
        .withIndex("by_logical_id", (q) => q.eq("id", agentChangesetId))
        .first(),
    );
    expect(agentRow).toMatchObject({ source: "mcp", createdBy: { kind: "agent" } });

    const bob = t.withIdentity(s.bob.identity);
    const changesetId = newLogicalId();
    await bob.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "From the CLI",
      source: "cli",
    });
    const memberRow = await t.run(async (ctx) =>
      ctx.db
        .query("changesets")
        .withIndex("by_logical_id", (q) => q.eq("id", changesetId))
        .first(),
    );
    expect(memberRow?.source).toBe("cli");
  });

  it("publishing as the agent writes the live operations with the agent's attribution", async () => {
    const { t, agent, agentChangesetId } = await seedDrafts(false);
    await runAsAgent(
      t,
      agent.keyHash,
      async ({ db, sys, access }) => {
        await publishChangeset({ db, sys }, access, {
          operationId: newLogicalId(),
          changesetId: agentChangesetId,
        });
      },
      "mcp",
    );
    const ops = await t.run((ctx) => ctx.db.query("operations").collect());
    const issueOp = ops.find(
      (op) =>
        op.rootKind === "issue" &&
        op.entityKind === "issue" &&
        op.kind === "create" &&
        op.actor.kind === "agent",
    );
    expect(issueOp).toMatchObject({
      actor: { kind: "agent", id: agent.agentId },
      onBehalfOf: { kind: "member" },
      source: "mcp",
    });
    const published = ops.find(
      (op) =>
        op.rootKind === "changeset" &&
        op.entityId === agentChangesetId &&
        (op.patch as { status?: string }).status === "published",
    );
    expect(published).toMatchObject({
      actor: { kind: "agent", id: agent.agentId },
      onBehalfOf: { kind: "member" },
      source: "mcp",
    });
  });
});

describe("own-row policy clauses", () => {
  it("refuse an agent whose delegator is the row's member", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
    });
    await runAsAgent(t, keyHash, async ({ db, rawDb }) => {
      const row = (await rawDb
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", s.bob.memberId),
        )
        .first())!;
      expect(await codeOf(() => db.patch(row._id, { archivedAt: Date.now() }))).toBe("FORBIDDEN");

      const now = Date.now();
      expect(
        await codeOf(() =>
          db.insert("externalIdentities", {
            id: newLogicalId(),
            workspaceId: s.workspaceId,
            scopeKey: "ws",
            rev: 1,
            createdAt: now,
            updatedAt: now,
            createdBy: { kind: "member", id: s.bob.memberId },
            memberId: s.bob.memberId,
            provider: "github",
            externalUserId: "1",
            login: "bob",
          }),
        ),
      ).toBe("FORBIDDEN");
    });
  });

  it("still let the member act on their own rows", async () => {
    const { t, s } = await setup();
    const bob = t.withIdentity(s.bob.identity);
    await bob.mutation(api.teams.removeTeamMember, {
      workspaceId: s.workspaceId,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", s.bob.memberId),
        )
        .collect(),
    );
    expect(rows.find((row) => row.teamId === s.teamB)?.archivedAt).toBeDefined();
  });
});

describe("attribution threading", () => {
  const attributed = (agentId: string, memberId: string, source: string) => ({
    actor: { kind: "agent", id: agentId },
    onBehalfOf: { kind: "member", id: memberId },
    source,
  });

  it("applyIssueCreate, applyIssueUpdate and applyIssueArchive write the agent's attribution", async () => {
    const { t, s } = await setup();
    const { agentId, keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });
    const issueId = newLogicalId();
    await runAsAgent(
      t,
      keyHash,
      async ({ db, sys, access }) => {
        const ctx = { db, sys };
        await applyIssueCreate(
          ctx,
          access,
          { issueId, teamId: s.teamA, title: "By agent" },
          operationMeta(access, newLogicalId()),
        );
        await applyIssueUpdate(
          ctx,
          access,
          { issueId, patch: { title: "Renamed" } },
          operationMeta(access, newLogicalId()),
        );
        await applyIssueArchive(ctx, access, { issueId }, operationMeta(access, newLogicalId()));
      },
      "mcp",
    );
    const ops = (await t.run((ctx) => ctx.db.query("operations").collect())).filter(
      (op) => op.rootId === issueId,
    );
    expect(ops.map((op) => op.kind)).toEqual(["create", "update", "archive"]);
    for (const op of ops) {
      expect(op).toMatchObject(attributed(agentId, s.alice.memberId, "mcp"));
    }
    const issue = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    expect(issue?.createdBy).toEqual({ kind: "agent", id: agentId });
  });

  it("the model's createIssue, updateIssue and archiveIssue use the request's source", async () => {
    const { t, s } = await setup();
    const { agentId, keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });
    const issueId = newLogicalId();
    await runAsAgent(
      t,
      keyHash,
      async ({ db, sys, access }) => {
        const ctx = { db, sys };
        await createIssue(ctx, access, {
          operationId: newLogicalId(),
          issueId,
          teamId: s.teamA,
          title: "By agent",
        });
        await updateIssue(ctx, access, {
          operationId: newLogicalId(),
          issueId,
          patch: { priority: 2 },
        });
        await archiveIssue(ctx, access, { operationId: newLogicalId(), issueId });
      },
      "cli",
    );
    const ops = (await t.run((ctx) => ctx.db.query("operations").collect())).filter(
      (op) => op.rootId === issueId,
    );
    expect(ops).toHaveLength(3);
    for (const op of ops) expect(op).toMatchObject(attributed(agentId, s.alice.memberId, "cli"));
  });

  it("a member's operations keep source app and carry no onBehalfOf", async () => {
    const { t, s, issueA } = await setup();
    const ops = (await t.run((ctx) => ctx.db.query("operations").collect())).filter(
      (op) => op.rootId === issueA.issueId,
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ source: "app", actor: { kind: "member" } });
    expect(ops[0]).not.toHaveProperty("onBehalfOf");
    expect(s.workspaceId).toBeDefined();
  });

  it("operationMeta falls back to app, or to the given source, for a member", async () => {
    const { t, s } = await setup();
    const access = await t.run(async (ctx) => {
      const { computeAuth } = await import("../convex/lib/guard");
      const auth = await computeAuth(
        ctx.db,
        {
          tokenIdentifier: s.alice.identity.tokenIdentifier,
          email: "alice@example.com",
          name: null,
        },
        s.workspaceId,
      );
      return operationMeta(auth, "op-1");
    });
    expect(access).toEqual({
      operationId: "op-1",
      source: "app",
      actor: { kind: "member", id: s.alice.memberId },
    });
    expect(access).not.toHaveProperty("onBehalfOf");
  });
});

describe("agent wrappers", () => {
  const newFixtureTest = () =>
    convexTest(schema, {
      ...modules,
      "../convex/agentFixture.ts": () => import("./fixtures/agentFns"),
    });
  const fixture = anyApi.agentFixture!;

  it("marks the registered function and keeps it internal", () => {
    const handler = async () => null;
    const q = agentQuery({ args: {}, handler });
    const m = agentMutation({ args: {}, handler });
    const markerOf = (fn: unknown) => (fn as { __rumikGuard?: string }).__rumikGuard;
    expect(markerOf(q)).toBe("agent");
    expect(markerOf(m)).toBe("agent");
    for (const fn of [q, m]) {
      expect((fn as { isInternal?: boolean }).isInternal).toBe(true);
      expect((fn as { isPublic?: boolean }).isPublic).toBeUndefined();
    }
  });

  it("builds the agent ctx from the key hash alone, with no identity", async () => {
    const t = newFixtureTest();
    const s = await seedWorkspace(t);
    const { agentId, keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
    });

    const query = await t.query(fixture.whoQuery, { keyHash, source: "mcp", note: "n" });
    expect(query).toEqual({
      data: {
        argKeys: ["note"],
        actor: { kind: "agent", id: agentId },
        onBehalfOf: { kind: "member", id: s.alice.memberId },
        source: "mcp",
        dbHasInsert: false,
        sysKeys: [
          "agentDirectory",
          "auditName",
          "db",
          "docRoot",
          "issueScope",
          "noteIdUsed",
          "ownedWorkspaceCount",
          "publishUndo",
          "sprintHasIssues",
          "storageFile",
          "storageReferenced",
          "viewIdUsed",
        ],
      },
      _agentMeta: { ws: s.workspaceId },
    });

    const mutation = await t.mutation(fixture.whoMutation, { keyHash });
    expect(mutation).toMatchObject({ dbHasInsert: true });
    const op = await t.run((ctx) =>
      ctx.db
        .query("operations")
        .filter((q) => q.eq(q.field("actor.id"), agentId))
        .first(),
    );
    expect(op).toMatchObject({
      actor: { kind: "agent", id: agentId },
      onBehalfOf: { kind: "member", id: s.alice.memberId },
      source: "cli",
    });
  });

  it("an unknown key is UNAUTHENTICATED", async () => {
    const t = newFixtureTest();
    expect(await codeOf(() => t.query(fixture.whoQuery, { keyHash: "nope" }))).toBe(
      "UNAUTHENTICATED",
    );
    expect(await codeOf(() => t.mutation(fixture.whoMutation, { keyHash: "nope" }))).toBe(
      "UNAUTHENTICATED",
    );
  });
});
