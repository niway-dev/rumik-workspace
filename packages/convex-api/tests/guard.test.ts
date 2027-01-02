import type { ScopeKey } from "@rumik/domain/scope";
import { anyApi } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import type { DatabaseReader, QueryCtx } from "../convex/_generated/server";
import schema from "../convex/schema";
import {
  buildGuardedCtx,
  computeAuth,
  guardedMutation,
  guardedQuery,
  identityMutation,
  identityQuery,
} from "../convex/lib/guard";
import { toRules, type Policy } from "../convex/lib/policy";
import {
  MEMBER_ID,
  TEAM_ID,
  TEAM_MEMBER_ID,
  USER_1,
  USER_2,
  WORKSPACE_ID,
  identityOf,
  insertMember,
  insertTeam,
  insertTeamMember,
  insertWorkspace,
  modules,
  newTest,
  testId,
} from "./helpers";

const TEAM_B = testId(5);
const OTHER_WORKSPACE = testId(6);

// `t.run` serializes its result as Convex values, which have no `Set`: project the sets to sorted
// arrays inside the callback, where `computeAuth` runs.
const sorted = (set: ReadonlySet<string>) => [...set].sort();

/** null when `run` succeeds; otherwise whether it threw an appError and which code (a bare `Error` has none). */
async function attempt(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data;
    return { isAppError: data?.code !== undefined, code: data?.code ?? null };
  }
}
const FORBIDDEN = { isAppError: true, code: "FORBIDDEN" };
const BARE_ERROR = { isAppError: false, code: null };

async function authFor(t: ReturnType<typeof newTest>, user = USER_1, workspaceId = WORKSPACE_ID) {
  return await t.run(async (ctx) => {
    const {
      readableScopes,
      writableScopes,
      teamIds,
      leadTeamIds,
      workflowTeamIds,
      structureTeamIds,
      ...rest
    } = await computeAuth(ctx.db, identityOf(user), workspaceId);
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

describe("computeAuth", () => {
  it("computeAuth builds readable and writable scopes", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertTeam(t); // team A
    await insertTeam(t, { id: TEAM_B, key: "TWO", scopeKey: "ws" });
    // A team and a member of another workspace never leak into the sets.
    await insertWorkspace(t, { id: OTHER_WORKSPACE, slug: "o" });
    await insertTeam(t, { id: testId(7), workspaceId: OTHER_WORKSPACE, key: "OTH" });

    // A plain member of team A.
    const member = await insertMember(t);
    await insertTeamMember(t);
    const asMember = await authFor(t);
    expect(asMember).toMatchObject({
      workspaceId: WORKSPACE_ID,
      accessVersion: 1,
      actor: { kind: "member", id: MEMBER_ID },
      isOwner: false,
      isAdmin: false,
    });
    expect(asMember.member._id).toBe(member._id);
    const ownScopes = ["user:" + MEMBER_ID, "team:" + TEAM_ID, "ws"].sort();
    expect(asMember.readableScopes).toEqual(ownScopes);
    expect(asMember.writableScopes).toEqual(ownScopes);
    expect(asMember.teamIds).toEqual([TEAM_ID]);
    expect(asMember.leadTeamIds).toEqual([]);

    // A lead of team A: same scopes, plus the lead set.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) => q.eq("workspaceId", WORKSPACE_ID))
        .unique();
      await ctx.db.patch(row!._id, { role: "lead" });
    });
    const asLead = await authFor(t);
    expect(asLead.readableScopes).toEqual(ownScopes);
    expect(asLead.writableScopes).toEqual(ownScopes);
    expect(asLead.teamIds).toEqual([TEAM_ID]);
    expect(asLead.leadTeamIds).toEqual([TEAM_ID]);

    // An admin in team A but outside team B reads B and cannot write it.
    await t.run((ctx) => ctx.db.patch(member._id, { role: "admin" }));
    const asAdmin = await authFor(t);
    expect(asAdmin).toMatchObject({ isAdmin: true, isOwner: false });
    expect(asAdmin.readableScopes).toEqual(
      ["user:" + MEMBER_ID, "team:" + TEAM_ID, "team:" + TEAM_B, "ws"].sort(),
    );
    expect(asAdmin.writableScopes).toEqual(ownScopes);
    expect(asAdmin.teamIds).toEqual([TEAM_ID]);
    expect(asAdmin.leadTeamIds).toEqual([TEAM_ID]);

    // An owner is an admin too.
    await t.run((ctx) => ctx.db.patch(member._id, { role: "owner" }));
    const asOwner = await authFor(t);
    expect(asOwner).toMatchObject({ isAdmin: true, isOwner: true });
    expect(asOwner.readableScopes).toContain("team:" + TEAM_B);
    expect(asOwner.writableScopes).not.toContain("team:" + TEAM_B);
  });

  it("computeAuth ignores archived teamMembers rows", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertTeam(t);
    await insertTeam(t, { id: TEAM_B, key: "TWO" });
    await insertMember(t);
    await insertMember(t, { id: testId(8), userId: USER_2 });
    // Left team A (archived lead row); active in B; someone else leads A.
    await insertTeamMember(t, { role: "lead", archivedAt: 5 });
    await insertTeamMember(t, {
      id: testId(9),
      teamId: TEAM_B,
      scopeKey: "team:" + TEAM_B,
      role: "lead",
    });
    await insertTeamMember(t, { id: testId(10), memberId: testId(8), role: "lead" });
    const access = await authFor(t);
    expect(access.teamIds).toEqual([TEAM_B]);
    expect(access.leadTeamIds).toEqual([TEAM_B]);
    expect(access.readableScopes).toEqual(["user:" + MEMBER_ID, "team:" + TEAM_B, "ws"].sort());
    expect(access.writableScopes).toEqual(access.readableScopes);
  });

  it("computeAuth refuses non-members and revoked members", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertWorkspace(t, { id: OTHER_WORKSPACE, slug: "o" });

    // No member row in the workspace at all, and only a row in another workspace.
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await insertMember(t, { id: testId(11), workspaceId: OTHER_WORKSPACE });
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

    // Unknown workspace.
    await expect(authFor(t, USER_1, testId(99))).rejects.toMatchObject({
      data: { code: "NOT_FOUND" },
    });

    // Suspended, and only removed rows.
    const suspended = await insertMember(t, { status: "suspended" });
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "MEMBER_REVOKED" } });
    await t.run((ctx) => ctx.db.patch(suspended._id, { status: "removed" }));
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "MEMBER_REVOKED" } });

    // A removed row plus a newer active row: the active row wins.
    const active = await insertMember(t, { id: testId(12), createdAt: 10 });
    const access = await authFor(t);
    expect(access.member._id).toBe(active._id);
    expect(access.actor).toEqual({ kind: "member", id: testId(12) });

    // Two rows that are not removed break the invariant.
    await insertMember(t, { id: testId(13), status: "suspended" });
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "INTERNAL" } });
    await t.run((ctx) =>
      ctx.db
        .query("members")
        .collect()
        .then((rows) => rows.find((r) => r.id === testId(13))!)
        .then((row) => ctx.db.patch(row._id, { status: "active" })),
    );
    await expect(authFor(t)).rejects.toMatchObject({ data: { code: "INTERNAL" } });
  });
});

describe("buildGuardedCtx", () => {
  it("policy denies unreadable scopes and server-only tables", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertTeam(t); // team A, the caller's team
    await insertTeam(t, { id: TEAM_B, key: "TWO" });
    await insertMember(t);
    await insertTeamMember(t);
    // A row in team B's scope, which the caller (not in team B) must not see. Roster rows now live
    // in `ws`; this one stands for any row of the team scope, and for a roster row not migrated yet.
    await insertTeamMember(t, {
      id: testId(8),
      teamId: TEAM_B,
      memberId: testId(9),
      scopeKey: `team:${TEAM_B}`,
    });

    const result = await t.run(async (ctx) => {
      // A raw row in a serverOnly table.
      await ctx.db.insert("invitations", {
        id: testId(10),
        workspaceId: WORKSPACE_ID,
        email: "b@x.io",
        role: "member",
        teamIds: [],
        tokenHash: "hash",
        invitedBy: MEMBER_ID,
        expiresAt: 1,
        createdAt: 0,
      });
      const rawInvitation = await ctx.db.query("invitations").first();
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);

      const teamMembers = await g.db.query("teamMembers").collect();
      const hiddenTeamMember = await ctx.db
        .query("teamMembers")
        .withIndex("by_logical_id", (q) => q.eq("id", testId(8)))
        .first();
      const hiddenGet = await g.db.get(hiddenTeamMember!._id);

      const invitationGet = await g.db.get(rawInvitation!._id);
      const invitationQuery = await g.db.query("invitations").collect();
      const sysInvitationGet = await g.sys.db.get(rawInvitation!._id);
      const sysInvitationQuery = await g.sys.db.query("invitations").collect();
      // The sys reader sees nothing outside the serverOnly tables.
      const sysMembers = await g.sys.db.query("members").collect();

      const insertMemberRow = {
        id: testId(11),
        workspaceId: WORKSPACE_ID,
        scopeKey: "ws",
        rev: 1,
        createdAt: 0,
        updatedAt: 0,
        createdBy: { kind: "system", id: "system" },
        userId: USER_2,
        email: "c@x.io",
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "C",
      } as const;
      return {
        teamMemberIds: teamMembers.map((r) => r.id),
        hiddenGet,
        invitationGet,
        invitationQuery,
        sysInvitationId: sysInvitationGet?.id ?? null,
        sysInvitationQueryIds: sysInvitationQuery.map((r) => r.id),
        sysMembers,
        deniedMemberInsert: await attempt(() => g.db.insert("members", insertMemberRow)),
        deniedWorkspaceInsert: await attempt(() =>
          g.db.insert("workspaces", {
            ...insertMemberRow,
            name: "N",
            slug: "n",
            issuePrefix: "NNN",
            previousPrefixes: [],
            timezone: "UTC",
          } as never),
        ),
        // A write to a serverOnly table through ctx.db is a bare Error, not an appError.
        invitationInsert: await attempt(() =>
          g.db.insert("invitations", {
            id: testId(12),
            workspaceId: WORKSPACE_ID,
            email: "d@x.io",
            role: "member",
            teamIds: [],
            tokenHash: "h2",
            invitedBy: MEMBER_ID,
            expiresAt: 1,
            createdAt: 0,
          }),
        ),
      };
    });

    // Own team's row kept, team B's row dropped.
    expect(result.teamMemberIds).toEqual([TEAM_MEMBER_ID]);
    expect(result.hiddenGet).toBeNull();
    // serverOnly: nothing through ctx.db, readable through ctx.sys.db.
    expect(result.invitationGet).toBeNull();
    expect(result.invitationQuery).toEqual([]);
    expect(result.sysInvitationId).toBe(testId(10));
    expect(result.sysInvitationQueryIds).toEqual([testId(10)]);
    expect(result.sysMembers).toEqual([]);
    // Denied inserts: FORBIDDEN as an appError, and the bare Error for a serverOnly table.
    expect(result.deniedMemberInsert).toEqual({ isAppError: true, code: "FORBIDDEN" });
    expect(result.deniedWorkspaceInsert).toEqual({ isAppError: true, code: "FORBIDDEN" });
    expect(result.invitationInsert).toEqual({ isAppError: false, code: null });
  });

  it("builds a reader without insert for a query ctx", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);
    await insertTeam(t);
    await insertTeamMember(t);

    const result = await t.run(async (ctx) => {
      // The Convex runtime's query ctx has a `db` without `insert` (`setupReader`); build the same shape.
      const { get, query, normalizeId, system } = ctx.db;
      const queryCtx = { ...ctx, db: { get, query, normalizeId, system } } as unknown as QueryCtx;
      const g = await buildGuardedCtx(queryCtx, identityOf(), WORKSPACE_ID);
      return {
        dbHasInsert: "insert" in g.db,
        sysHasInsert: "insert" in g.sys.db,
        teamMemberIds: (await g.db.query("teamMembers").collect()).map((r) => r.id),
        sysKeys: Object.keys(g.sys).sort(),
      };
    });

    expect(result).toEqual({
      dbHasInsert: false,
      sysHasInsert: false,
      teamMemberIds: [TEAM_MEMBER_ID],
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
    });
  });
});

const ROOT_ID = testId(20);
const baseOp = {
  kind: "update",
  scopeKey: "ws",
  rootKind: "issue",
  rootId: ROOT_ID,
  rootRev: 1,
  entityKind: "issue",
  entityId: ROOT_ID,
  patch: { title: "x" },
} as const;

describe("Sys", () => {
  it("appendOperation sequences per scope", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);

    const result = await t.run(async (ctx) => {
      const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const ws1 = await sys.appendOperation({ ...baseOp, rootRev: 2 });
      const ws2 = await sys.appendOperation({
        ...baseOp,
        operationId: "op-explicit",
        source: "cli",
      });
      const team1 = await sys.appendOperation({ ...baseOp, scopeKey: `team:${TEAM_ID}` });
      const pointer = await sys.appendOperation({
        ...baseOp,
        kind: "pointer",
        patch: { child: "c" },
      });
      const ops = await ctx.db.query("operations").collect();
      const sequences = await ctx.db.query("scopeSequences").collect();
      return {
        seqs: [ws1.seq, ws2.seq, team1.seq, pointer.seq],
        ops: ops.map((o) => ({
          scopeKey: o.scopeKey,
          seq: o.seq,
          kind: o.kind,
          operationId: o.operationId,
          source: o.source,
          actor: o.actor,
          rootRev: o.rootRev,
          patch: o.patch,
          workspaceId: o.workspaceId,
        })),
        sequences: sequences.map((s) => [s.scopeKey, s.lastSeq]).sort(),
      };
    });

    expect(result.seqs).toEqual([1, 2, 1, 3]);
    expect(result.sequences).toEqual([
      [`team:${TEAM_ID}`, 1],
      ["ws", 3],
    ]);
    const [first, second, , pointer] = result.ops;
    expect(first).toMatchObject({
      seq: 1,
      source: "app",
      rootRev: 2,
      actor: { kind: "member", id: MEMBER_ID },
      workspaceId: WORKSPACE_ID,
    });
    expect(first?.operationId).toMatch(/^[0-9a-f]{8}-/);
    expect(second).toMatchObject({ operationId: "op-explicit", source: "cli" });
    expect(second).toHaveProperty("rootRev", 1);
    expect(pointer).toMatchObject({ seq: 3, kind: "pointer", patch: { child: "c", headRev: 3 } });

    // A duplicate operationId is refused, even in another scope, and writes nothing.
    const snapshot = () =>
      t.run(async (ctx) => ({
        operations: (await ctx.db.query("operations").collect()).length,
        sequences: (await ctx.db.query("scopeSequences").collect())
          .map((s) => [s.scopeKey, s.lastSeq])
          .sort(),
      }));
    const before = await snapshot();
    expect(before.operations).toBe(4);
    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.appendOperation({
          ...baseOp,
          scopeKey: `team:${TEAM_ID}`,
          operationId: "op-explicit",
        });
      }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(await snapshot()).toEqual(before);

    // A malformed scope key is refused before anything is written.
    const malformed = "nope" as unknown as ScopeKey;
    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.appendOperation({ ...baseOp, scopeKey: malformed });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.appendOperation({ ...baseOp, kind: "exit", fromScopeKey: malformed });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    expect(await snapshot()).toEqual(before);
  });

  it("appendOperation refuses an empty or over-long operationId", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);

    for (const operationId of ["", "x".repeat(201)]) {
      await expect(
        t.run(async (ctx) => {
          const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
          await sys.appendOperation({ ...baseOp, operationId });
        }),
      ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    }
    // The longest allowed id is accepted, and nothing was written by the refused calls.
    const result = await t.run(async (ctx) => {
      const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const appended = await sys.appendOperation({ ...baseOp, operationId: "x".repeat(200) });
      return { appended, count: (await ctx.db.query("operations").collect()).length };
    });
    expect(result).toEqual({ appended: { seq: 1 }, count: 1 });
  });

  it("appendOperation refuses an unregistered root kind and a missing rootRev", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);
    const refused = (op: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.appendOperation({ ...baseOp, ...op } as never);
      });
    await expect(refused({ rootKind: "invitation" })).rejects.toMatchObject({
      data: { code: "INTERNAL" },
    });
    await expect(refused({ rootRev: undefined })).rejects.toMatchObject({
      data: { code: "INTERNAL" },
    });
    expect(await t.run((ctx) => ctx.db.query("operations").collect())).toHaveLength(0);
  });

  it("allocateIssueNumber throws INTERNAL without a counter row", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);

    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        return await sys.allocateIssueNumber();
      }),
    ).rejects.toMatchObject({ data: { code: "INTERNAL", message: "Issue counter missing" } });

    // issue 08 creates the row in production; here it is inserted by hand.
    await t.run((ctx) => ctx.db.insert("issueCounters", { workspaceId: WORKSPACE_ID, next: 7 }));
    const numbers = await t.run(async (ctx) => {
      const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      return [await sys.allocateIssueNumber(), await sys.allocateIssueNumber()];
    });
    expect(numbers).toEqual([7, 8]);
    const next = await t.run(async (ctx) => (await ctx.db.query("issueCounters").first())?.next);
    expect(next).toBe(9);
  });

  it("bumpAccessVersion raises accessVersion and rev without writing an operation", async () => {
    const t = newTest();
    await insertWorkspace(t);
    await insertMember(t);
    // A plain member may not write `members` through `ctx.db`; the bump uses the raw db.
    const other = await insertMember(t, {
      id: testId(30),
      userId: USER_2,
      accessVersion: 4,
      rev: 3,
    });

    const returned = await t.run(async (ctx) => {
      const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      return await sys.bumpAccessVersion(other.id);
    });
    expect(returned).toBe(5);

    const row = await t.run((ctx) => ctx.db.get(other._id));
    expect(row).toMatchObject({ accessVersion: 5, rev: 4 });
    expect(row?.updatedAt).toBeGreaterThan(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("operations").collect()).length)).toBe(0);

    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.bumpAccessVersion(testId(99));
      }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });
});

describe("wrappers", () => {
  it("wrappers mark the registered function", () => {
    const handler = async () => null;
    const wsQuery = guardedQuery({ args: {}, handler });
    const wsMutation = guardedMutation({ args: {}, handler });
    const idQuery = identityQuery({ args: {}, handler });
    const idMutation = identityMutation({ args: {}, handler });

    // The marker is read by the coverage test (07b), not part of the wrapper's declared type.
    const markerOf = (fn: unknown) => (fn as { __rumikGuard?: string }).__rumikGuard;
    expect(markerOf(wsQuery)).toBe("workspace");
    expect(markerOf(wsMutation)).toBe("workspace");
    expect(markerOf(idQuery)).toBe("identity");
    expect(markerOf(idMutation)).toBe("identity");

    for (const fn of [wsQuery, wsMutation, idQuery, idMutation]) {
      expect(fn.isPublic).toBe(true);
    }
    expect(wsQuery.isQuery).toBe(true);
    expect(idQuery.isQuery).toBe(true);
    expect(wsMutation.isMutation).toBe(true);
    expect(idMutation.isMutation).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Cross-workspace isolation: every row below belongs to OTHER_WORKSPACE, and the caller (USER_1,
// MEMBER_ID) is a member of WORKSPACE_ID only.

const OTHER_TEAM = testId(7);
const OTHER_MEMBER = testId(40);
const OTHER_TEAM_MEMBER = testId(41);

/** WORKSPACE_ID with the caller in team A, plus a second workspace holding a team, a member and memberships. */
async function seedTwoWorkspaces(t: ReturnType<typeof newTest>, callerRole: "member" | "admin") {
  await insertWorkspace(t);
  await insertTeam(t);
  await insertMember(t, { role: callerRole });
  await insertTeamMember(t);
  await insertWorkspace(t, { id: OTHER_WORKSPACE, slug: "o" });
  await insertTeam(t, { id: OTHER_TEAM, workspaceId: OTHER_WORKSPACE, key: "OTH" });
  const otherMember = await insertMember(t, {
    id: OTHER_MEMBER,
    workspaceId: OTHER_WORKSPACE,
    userId: USER_2,
  });
  // The caller's own member id also holds a membership in the other workspace's team, and so does
  // the other member: computeAuth must read neither.
  await insertTeamMember(t, {
    id: OTHER_TEAM_MEMBER,
    workspaceId: OTHER_WORKSPACE,
    teamId: OTHER_TEAM,
    memberId: MEMBER_ID,
  });
  await insertTeamMember(t, {
    id: testId(42),
    workspaceId: OTHER_WORKSPACE,
    teamId: OTHER_TEAM,
    memberId: OTHER_MEMBER,
  });
  return { otherMember };
}

describe("cross-workspace isolation", () => {
  it("computeAuth never adds another workspace's teams to the scopes", async () => {
    const t = newTest();
    await seedTwoWorkspaces(t, "member");
    const asMember = await authFor(t);
    expect(asMember.teamIds).toEqual([TEAM_ID]);
    expect(asMember.readableScopes).toEqual(["user:" + MEMBER_ID, "team:" + TEAM_ID, "ws"].sort());
    expect(asMember.writableScopes).toEqual(asMember.readableScopes);

    // An admin reads every team of the workspace, and still none of the other workspace.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("members")
        .withIndex("by_logical_id", (q) => q.eq("id", MEMBER_ID))
        .unique();
      await ctx.db.patch(row!._id, { role: "admin" });
    });
    const asAdmin = await authFor(t);
    expect(asAdmin.readableScopes).toEqual(["user:" + MEMBER_ID, "team:" + TEAM_ID, "ws"].sort());
    expect(asAdmin.readableScopes).not.toContain("team:" + OTHER_TEAM);
    expect(asAdmin.teamIds).toEqual([TEAM_ID]);
  });

  it("the guarded reader drops rows of other workspaces and of forged workspace ids", async () => {
    for (const role of ["member", "admin"] as const) {
      const t = newTest();
      const { otherMember } = await seedTwoWorkspaces(t, role);
      // A row that claims this workspaceId but is not this workspace.
      await insertWorkspace(t, { id: testId(50), workspaceId: WORKSPACE_ID, slug: "forged" });

      const result = await t.run(async (ctx) => {
        const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        const otherTeam = await ctx.db
          .query("teams")
          .withIndex("by_logical_id", (q) => q.eq("id", OTHER_TEAM))
          .unique();
        return {
          workspaces: (await g.db.query("workspaces").collect()).map((r) => r.id),
          members: (await g.db.query("members").collect()).map((r) => r.id),
          teams: (await g.db.query("teams").collect()).map((r) => r.id),
          teamMembers: (await g.db.query("teamMembers").collect()).map((r) => r.id),
          otherMemberGet: await g.db.get(otherMember._id),
          otherTeamGet: await g.db.get(otherTeam!._id),
        };
      });

      expect(result).toEqual({
        workspaces: [WORKSPACE_ID],
        members: [MEMBER_ID],
        teams: [TEAM_ID],
        teamMembers: [TEAM_MEMBER_ID],
        otherMemberGet: null,
        otherTeamGet: null,
      });
    }
  });

  it("an admin cannot insert or patch rows of another workspace", async () => {
    const t = newTest();
    const { otherMember } = await seedTwoWorkspaces(t, "admin");

    const result = await t.run(async (ctx) => {
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const otherTeam = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", OTHER_TEAM))
        .unique();
      const rootFields = {
        rev: 1,
        createdAt: 0,
        updatedAt: 0,
        createdBy: { kind: "system", id: "system" },
        workspaceId: OTHER_WORKSPACE,
        scopeKey: "ws",
      } as const;
      return {
        // The admin rule would allow these inserts; only the same-workspace check refuses them.
        member: await attempt(() =>
          g.db.insert("members", {
            ...rootFields,
            id: testId(60),
            userId: "https://x.convex.site|u9",
            email: "z@x.io",
            role: "member",
            status: "active",
            accessVersion: 1,
            displayName: "Z",
          }),
        ),
        team: await attempt(() =>
          g.db.insert("teams", { ...rootFields, id: testId(61), name: "Z", key: "ZZZ" }),
        ),
        // A patch first reads through the wrapper, which hides the row: a bare Error.
        patchMember: await attempt(() => g.db.patch(otherMember._id, { displayName: "X" })),
        patchTeam: await attempt(() => g.db.patch(otherTeam!._id, { name: "X" })),
        // Nothing was written by the refused calls.
        ownTeamCount: (await ctx.db.query("teams").collect()).length,
      };
    });

    expect(result.member).toEqual(FORBIDDEN);
    expect(result.team).toEqual(FORBIDDEN);
    expect(result.patchMember).toEqual(BARE_ERROR);
    expect(result.patchTeam).toEqual(BARE_ERROR);
    expect(result.ownTeamCount).toBe(2);
  });

  it("bumpAccessVersion refuses a member of another workspace", async () => {
    const t = newTest();
    const { otherMember } = await seedTwoWorkspaces(t, "member");

    await expect(
      t.run(async (ctx) => {
        const { sys } = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
        await sys.bumpAccessVersion(OTHER_MEMBER);
      }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    expect(await t.run((ctx) => ctx.db.get(otherMember._id))).toMatchObject({
      accessVersion: 1,
      rev: 1,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Modify rules through the wrapped writer, and the sys.db denial.

describe("write rules", () => {
  const externalIdentity = (id: string, memberId: string) =>
    ({
      id,
      workspaceId: WORKSPACE_ID,
      scopeKey: "ws",
      rev: 1,
      createdAt: 0,
      updatedAt: 0,
      createdBy: { kind: "system", id: "system" },
      memberId,
      provider: "github",
      externalUserId: id,
      login: "octo",
    }) as const;

  async function seed(t: ReturnType<typeof newTest>, role: "member" | "admin" = "member") {
    await insertWorkspace(t);
    await insertTeam(t); // team A, where the caller is a member
    await insertTeam(t, { id: TEAM_B, key: "TWO" });
    await insertMember(t, { role });
    await insertMember(t, { id: testId(30), userId: USER_2 });
    await insertTeamMember(t);
    // Another member's row in team A, readable by the caller (same team) but not theirs to modify.
    await insertTeamMember(t, { id: testId(31), memberId: testId(30) });
  }

  it("a plain member may only patch their own teamMembers row, and no externalIdentities row", async () => {
    const t = newTest();
    await seed(t);

    const result = await t.run(async (ctx) => {
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const idOf = async (table: "teams" | "members" | "teamMembers", id: string) =>
        (await ctx.db
          .query(table)
          .filter((q) => q.eq(q.field("id"), id))
          .unique())!._id;
      const theirExternal = await ctx.db.insert(
        "externalIdentities",
        externalIdentity(testId(70), testId(30)),
      );
      const ownExternal = await ctx.db.insert(
        "externalIdentities",
        externalIdentity(testId(71), MEMBER_ID),
      );
      return {
        team: await attempt(async () => g.db.patch(await idOf("teams", TEAM_ID), { name: "X" })),
        member: await attempt(async () =>
          g.db.patch(await idOf("members", testId(30)), { displayName: "X" }),
        ),
        ownMember: await attempt(async () =>
          g.db.patch(await idOf("members", MEMBER_ID), { role: "owner" }),
        ),
        theirExternal: await attempt(() => g.db.patch(theirExternal, { login: "x" })),
        ownExternal: await attempt(() => g.db.patch(ownExternal, { login: "x" })),
        insertExternal: await attempt(() =>
          g.db.insert("externalIdentities", externalIdentity(testId(72), MEMBER_ID)),
        ),
        otherTeamMember: await attempt(async () =>
          g.db.patch(await idOf("teamMembers", testId(31)), { role: "lead" }),
        ),
        ownTeamMember: await attempt(async () =>
          g.db.patch(await idOf("teamMembers", TEAM_MEMBER_ID), { archivedAt: 5 }),
        ),
      };
    });

    expect(result.team).toEqual(FORBIDDEN);
    expect(result.member).toEqual(FORBIDDEN);
    expect(result.ownMember).toEqual(FORBIDDEN);
    expect(result.theirExternal).toEqual(FORBIDDEN);
    // Layer 9b.1: even the member's own GitHub login is written by verified OAuth only.
    expect(result.ownExternal).toEqual(FORBIDDEN);
    expect(result.insertExternal).toEqual(FORBIDDEN);
    expect(result.otherTeamMember).toEqual(FORBIDDEN);
    expect(result.ownTeamMember).toBeNull();
  });

  it("a team lead patches their team and its memberships, an admin patches any team", async () => {
    const t = newTest();
    await seed(t);
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) => q.eq("workspaceId", WORKSPACE_ID))
        .first();
      await ctx.db.patch(row!._id, { role: "lead" });
    });

    const asLead = await t.run(async (ctx) => {
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const idOf = async (table: "teams" | "teamMembers", id: string) =>
        (await ctx.db
          .query(table)
          .filter((q) => q.eq(q.field("id"), id))
          .unique())!._id;
      return {
        team: await attempt(async () => g.db.patch(await idOf("teams", TEAM_ID), { name: "X" })),
        // The lead may modify another member's row in their team.
        teamMember: await attempt(async () =>
          g.db.patch(await idOf("teamMembers", testId(31)), { role: "lead" }),
        ),
        // Team B is readable (teams are workspace-wide) but the caller does not lead it.
        otherTeam: await attempt(async () =>
          g.db.patch(await idOf("teams", TEAM_B), { name: "X" }),
        ),
      };
    });
    expect(asLead).toEqual({ team: null, teamMember: null, otherTeam: FORBIDDEN });

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("members")
        .withIndex("by_logical_id", (q) => q.eq("id", MEMBER_ID))
        .unique();
      await ctx.db.patch(row!._id, { role: "admin" });
    });
    const asAdmin = await t.run(async (ctx) => {
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const team = await ctx.db
        .query("teams")
        .filter((q) => q.eq(q.field("id"), TEAM_B))
        .unique();
      const member = await ctx.db
        .query("members")
        .filter((q) => q.eq(q.field("id"), testId(30)))
        .unique();
      return {
        team: await attempt(() => g.db.patch(team!._id, { name: "X" })),
        member: await attempt(() => g.db.patch(member!._id, { displayName: "X" })),
      };
    });
    expect(asAdmin).toEqual({ team: null, member: null });
  });

  it("ctx.sys.db refuses writes outside the server-only tables", async () => {
    const t = newTest();
    await seed(t, "admin");

    const result = await t.run(async (ctx) => {
      const g = await buildGuardedCtx(ctx, identityOf(), WORKSPACE_ID);
      const team = await ctx.db.query("teams").first();
      return {
        // Even for an admin, who may write `teams` through ctx.db.
        teamInsert: await attempt(() =>
          g.sys.db.insert("teams", {
            id: testId(80),
            workspaceId: WORKSPACE_ID,
            scopeKey: "ws",
            rev: 1,
            createdAt: 0,
            updatedAt: 0,
            createdBy: { kind: "system", id: "system" },
            name: "N",
            key: "NNN",
          }),
        ),
        teamPatch: await attempt(() => g.sys.db.patch(team!._id, { name: "X" })),
        counterInsert: await attempt(() =>
          g.sys.db.insert("issueCounters", { workspaceId: WORKSPACE_ID, next: 1 }),
        ),
        // The same server-only table is closed through ctx.db.
        counterInsertViaDb: await attempt(() =>
          g.db.insert("issueCounters", { workspaceId: WORKSPACE_ID, next: 1 }),
        ),
      };
    });

    expect(result.teamInsert).toEqual(BARE_ERROR);
    expect(result.teamPatch).toEqual(BARE_ERROR);
    expect(result.counterInsert).toBeNull();
    expect(result.counterInsertViaDb).toEqual(BARE_ERROR);
  });
});

describe("toRules", () => {
  // No real table uses `scoped` yet, so a fake policy exercises that branch.
  const fake = { notes: { mode: "scoped" } } as unknown as Policy;
  const rawDb = {} as DatabaseReader; // only the `child` mode reads through it
  const rules = toRules(fake, rawDb) as unknown as Record<
    string,
    {
      read(a: unknown, row: unknown): Promise<boolean>;
      insert(a: unknown, row: unknown): Promise<unknown>;
      modify(a: unknown, row: unknown): Promise<unknown>;
    }
  >;
  const access = {
    workspaceId: WORKSPACE_ID,
    readableScopes: new Set(["ws", "team:t1", "team:t2"]),
    writableScopes: new Set(["ws", "team:t1"]),
  };
  const row = (scopeKey: string, workspaceId = WORKSPACE_ID) => ({ workspaceId, scopeKey });

  it("scoped tables read the readable scopes and write the writable ones of one workspace", async () => {
    const notes = rules.notes!;
    expect(await notes.read(access, row("team:t2"))).toBe(true);
    expect(await notes.read(access, row("team:t3"))).toBe(false);
    expect(await notes.read(access, row("ws", OTHER_WORKSPACE))).toBe(false);

    for (const action of ["insert", "modify"] as const) {
      expect(await notes[action](access, row("team:t1"))).toBe(true);
      // Readable but not writable, unwritable, and the wrong workspace.
      expect(await attempt(() => notes[action](access, row("team:t2")))).toEqual(FORBIDDEN);
      expect(await attempt(() => notes[action](access, row("team:t3")))).toEqual(FORBIDDEN);
      expect(await attempt(() => notes[action](access, row("ws", OTHER_WORKSPACE)))).toEqual(
        FORBIDDEN,
      );
    }
  });

  it("child tables follow the root's scope through the raw database", async () => {
    // A raw database that answers the by_logical_id lookup with one root (or none).
    const dbWith = (root: unknown) =>
      ({
        query: () => ({ withIndex: () => ({ first: async () => root }) }),
      }) as unknown as DatabaseReader;
    const childRules = (root: unknown) =>
      toRules(
        { bodies: { mode: "child", rootTables: ["issues"] } } as unknown as Policy,
        dbWith(root),
      ).bodies as unknown as (typeof rules)[string];
    const child = (workspaceId = WORKSPACE_ID) => ({
      workspaceId,
      rootKind: "issue",
      rootId: "i1",
    });
    const root = (scopeKey: string, workspaceId = WORKSPACE_ID) => ({ workspaceId, scopeKey });

    // Readable and writable root: everything is allowed.
    const writable = childRules(root("team:t1"));
    expect(await writable.read(access, child())).toBe(true);
    expect(await writable.insert(access, child())).toBe(true);
    expect(await writable.modify(access, child())).toBe(true);

    // Readable but not writable root: reads, never writes.
    const readOnly = childRules(root("team:t2"));
    expect(await readOnly.read(access, child())).toBe(true);
    for (const action of ["insert", "modify"] as const) {
      expect(await attempt(() => readOnly[action](access, child()))).toEqual(FORBIDDEN);
    }

    // Unreadable root, missing root and a child of another workspace: hidden, and writes refused.
    for (const hidden of [childRules(root("team:t3")), childRules(null)]) {
      expect(await hidden.read(access, child())).toBe(false);
    }
    expect(await attempt(() => childRules(null).insert(access, child()))).toEqual(FORBIDDEN);
    expect(await attempt(() => childRules(null).modify(access, child()))).toEqual(FORBIDDEN);
    expect(await attempt(() => childRules(root("team:t3")).modify(access, child()))).toEqual(
      FORBIDDEN,
    );
    expect(await writable.read(access, child(OTHER_WORKSPACE))).toBe(false);
    expect(await attempt(() => writable.insert(access, child(OTHER_WORKSPACE)))).toEqual(FORBIDDEN);
    // A root that sits in another workspace never grants access.
    expect(await childRules(root("team:t1", OTHER_WORKSPACE)).read(access, child())).toBe(false);
    expect(
      await attempt(() => childRules(root("team:t1", OTHER_WORKSPACE)).insert(access, child())),
    ).toEqual(FORBIDDEN);
  });

  it("leaves serverOnly tables without a rule", () => {
    const only = toRules(
      { ops: { mode: "serverOnly" } } as unknown as Policy,
      {} as DatabaseReader,
    );
    expect(Object.keys(only)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The wrappers at runtime, through convex-test. The fixture module is mounted from `tests/` under
// a module name, so no test-only function lives under `convex/`.

const newFixtureTest = () =>
  convexTest(schema, {
    ...modules,
    "../convex/guardFixture.ts": () => import("./fixtures/guardedFns"),
  });
const fixture = anyApi.guardFixture!;
const asUser1 = {
  tokenIdentifier: USER_1,
  subject: "u1",
  issuer: "https://x.convex.site",
  email: "A@X.io",
  emailVerified: true,
  name: "Ann",
};

describe("wrappers at runtime", () => {
  it("a guarded function checks the identity before the workspace", async () => {
    const t = newFixtureTest();
    const args = { workspaceId: testId(99) };

    // No identity, unknown workspace: UNAUTHENTICATED wins over NOT_FOUND.
    expect(await attempt(() => t.query(fixture.wsQuery, args))).toEqual({
      isAppError: true,
      code: "UNAUTHENTICATED",
    });
    expect(await attempt(() => t.mutation(fixture.wsMutation, args))).toEqual({
      isAppError: true,
      code: "UNAUTHENTICATED",
    });
    const unverified = t.withIdentity({ ...asUser1, emailVerified: false });
    expect(await attempt(() => unverified.query(fixture.wsQuery, args))).toEqual({
      isAppError: true,
      code: "UNAUTHENTICATED",
    });

    const verified = t.withIdentity(asUser1);
    expect(await attempt(() => verified.query(fixture.wsQuery, args))).toEqual({
      isAppError: true,
      code: "NOT_FOUND",
    });
  });

  it("a guarded query and mutation get the guarded ctx without the workspace arg", async () => {
    const t = newFixtureTest();
    await insertWorkspace(t);
    await insertTeam(t);
    await insertMember(t);
    await insertTeamMember(t);
    const asMember = t.withIdentity(asUser1);
    const args = { workspaceId: WORKSPACE_ID, note: "n" };

    const query = await asMember.query(fixture.wsQuery, args);
    expect(query).toEqual({
      argKeys: ["note"],
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      // A real query ctx has a reader without `insert`, and `ctx.sys` is just `{ db }`.
      dbHasInsert: false,
      ctxKeys: expect.arrayContaining(["access", "db", "sys"]),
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
    });

    const mutation = await asMember.mutation(fixture.wsMutation, args);
    expect(mutation).toEqual({
      argKeys: ["note"],
      dbHasInsert: true,
      sysKeys: [
        "agentDirectory",
        "allocateDocNumber",
        "allocateIssueNumber",
        "appendOperation",
        "archiveOwnExternalIdentity",
        "auditName",
        "bumpAccessVersion",
        "canWriteDoc",
        "clearUnreadableSpecDocLinks",
        "db",
        "docGrantRows",
        "docIdUsed",
        "docRoot",
        "githubInstallationBindings",
        "insertNotification",
        "issueScope",
        "newAgentTeam",
        "noteIdUsed",
        "ownedWorkspaceCount",
        "parkDraftEra",
        "patchDocOt",
        "publishUndo",
        "refreshDocGrantSnapshots",
        "reviveDocGrant",
        "revokeAgentKeysOfMember",
        "revokeDocGrants",
        "revokeInvitationsOfMember",
        "setOwnUsername",
        "sprintHasIssues",
        "storageFile",
        "storageReferenced",
        "teamCanReadDoc",
        "unparkDraftEra",
        "upsertExternalIdentity",
        "viewIdUsed",
      ],
      teamCount: 1,
    });

    // A caller outside the workspace is refused with FORBIDDEN, not NOT_FOUND.
    const outsider = t.withIdentity({ ...asUser1, tokenIdentifier: USER_2, subject: "u2" });
    expect(await attempt(() => outsider.query(fixture.wsQuery, args))).toEqual(FORBIDDEN);
  });

  it("identity functions attach the verified identity and keep the raw db", async () => {
    const t = newFixtureTest();
    await insertWorkspace(t);
    await t.run((ctx) =>
      ctx.db.insert("invitations", {
        id: testId(10),
        workspaceId: WORKSPACE_ID,
        email: "b@x.io",
        role: "member",
        teamIds: [],
        tokenHash: "hash",
        invitedBy: MEMBER_ID,
        expiresAt: 1,
        createdAt: 0,
      }),
    );

    expect(await attempt(() => t.query(fixture.idQuery, {}))).toEqual({
      isAppError: true,
      code: "UNAUTHENTICATED",
    });
    expect(await attempt(() => t.mutation(fixture.idMutation, {}))).toEqual({
      isAppError: true,
      code: "UNAUTHENTICATED",
    });

    const asUser = t.withIdentity(asUser1);
    expect(await asUser.query(fixture.idQuery, {})).toEqual({
      identity: { tokenIdentifier: USER_1, email: "a@x.io", name: "Ann" },
      invitations: 1,
    });
    expect(await asUser.mutation(fixture.idMutation, {})).toEqual({
      email: "a@x.io",
      dbHasInsert: true,
    });
  });
});
