import type { ScopeKey } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import type { QueryCtx } from "../convex/_generated/server";
import {
  buildGuardedCtx,
  computeAuth,
  guardedMutation,
  guardedQuery,
  identityMutation,
  identityQuery,
} from "../convex/lib/guard";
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
  newTest,
  testId,
} from "./helpers";

const TEAM_B = testId(5);
const OTHER_WORKSPACE = testId(6);

// `t.run` serializes its result as Convex values, which have no `Set`: project the sets to sorted
// arrays inside the callback, where `computeAuth` runs.
const sorted = (set: ReadonlySet<string>) => [...set].sort();

async function authFor(t: ReturnType<typeof newTest>, user = USER_1, workspaceId = WORKSPACE_ID) {
  return await t.run(async (ctx) => {
    const { readableScopes, writableScopes, teamIds, leadTeamIds, ...rest } = await computeAuth(
      ctx.db,
      identityOf(user),
      workspaceId,
    );
    return {
      ...rest,
      readableScopes: sorted(readableScopes),
      writableScopes: sorted(writableScopes),
      teamIds: sorted(teamIds),
      leadTeamIds: sorted(leadTeamIds),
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
    // A row of team B that the caller (not in team B) must not see.
    await insertTeamMember(t, { id: testId(8), teamId: TEAM_B, memberId: testId(9) });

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

      const attempt = async (run: () => Promise<unknown>) => {
        try {
          await run();
          return null;
        } catch (error) {
          const data = (error as { data?: { code?: string } }).data;
          return { isAppError: data?.code !== undefined, code: data?.code ?? null };
        }
      };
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
        sysKeys: Object.keys(g.sys),
      };
    });

    expect(result).toEqual({
      dbHasInsert: false,
      sysHasInsert: false,
      teamMemberIds: [TEAM_MEMBER_ID],
      sysKeys: ["db"],
    });
  });
});

const ROOT_ID = testId(20);
const baseOp = {
  kind: "update",
  scopeKey: "ws",
  rootKind: "issue",
  rootId: ROOT_ID,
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
    expect(second).not.toHaveProperty("rootRev");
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
