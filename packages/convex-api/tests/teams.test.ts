import { describe, expect, it } from "vitest";
import { newLogicalId } from "@rumik/domain/scope";
import { api } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

const rows = (t: TestConvex, memberId: string) =>
  t.run(async (ctx) => ({
    member: await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first(),
    ops: (await ctx.db.query("operations").collect()).length,
  }));

describe("teams", () => {
  it("team and role changes raise the access version", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const w = { workspaceId: s.workspaceId };
    const base = { ...w, teamId: s.teamB, memberId: s.alice.memberId };

    /** The call raises the member's access version by exactly 1 and writes operations. */
    const raises = async (memberId: string, call: () => Promise<unknown>) => {
      const before = await rows(t, memberId);
      await call();
      const after = await rows(t, memberId);
      expect(after.member!.accessVersion).toBe(before.member!.accessVersion + 1);
      expect(after.ops).toBeGreaterThan(before.ops);
    };
    /** The call raises nothing and writes no operation. */
    const isNoop = async (memberId: string, call: () => Promise<unknown>) => {
      const before = await rows(t, memberId);
      await call();
      const after = await rows(t, memberId);
      expect(after.member!.accessVersion).toBe(before.member!.accessVersion);
      expect(after.member!.rev).toBe(before.member!.rev);
      expect(after.ops).toBe(before.ops);
    };

    // Member functions, on Bob.
    const bob = s.bob.memberId;
    const roleCall = (role: "admin" | "member") => () =>
      olivia.mutation(api.members.updateMemberRole, { ...w, memberId: bob, role });
    await raises(bob, roleCall("admin"));
    await isNoop(bob, roleCall("admin"));
    const suspend = () => olivia.mutation(api.members.suspendMember, { ...w, memberId: bob });
    await raises(bob, suspend);
    await isNoop(bob, suspend);
    const reactivate = () => olivia.mutation(api.members.reactivateMember, { ...w, memberId: bob });
    await raises(bob, reactivate);
    await isNoop(bob, reactivate);
    await raises(s.carol.memberId, () =>
      olivia.mutation(api.members.removeMember, { ...w, memberId: s.carol.memberId }),
    );

    // createTeam raises the creator's version.
    await raises(s.olivia.memberId, () =>
      olivia.mutation(api.teams.createTeam, { ...w, name: "Team C", key: "TMC" }),
    );

    // Team functions, on Alice (in team A only).
    await raises(s.alice.memberId, () => olivia.mutation(api.teams.addTeamMember, base));
    await expect(olivia.mutation(api.teams.addTeamMember, base)).rejects.toMatchObject({
      data: { code: "ALREADY_MEMBER" },
    });
    const lead = () => olivia.mutation(api.teams.setTeamMemberRole, { ...base, role: "lead" });
    await raises(s.alice.memberId, lead);
    await isNoop(s.alice.memberId, lead);
    await raises(s.alice.memberId, () =>
      olivia.mutation(api.teams.removeTeamMember, {
        ...w,
        teamId: s.teamB,
        memberId: s.alice.memberId,
      }),
    );

    // Revival clears archivedAt and writes an update, not a second row.
    await raises(s.alice.memberId, () => olivia.mutation(api.teams.addTeamMember, base));
    const teamRows = await t.run(async (ctx) =>
      (await ctx.db.query("teamMembers").collect()).filter(
        (r) => r.teamId === s.teamB && r.memberId === s.alice.memberId,
      ),
    );
    expect(teamRows).toHaveLength(1);
    expect(teamRows[0]).not.toHaveProperty("archivedAt");
    const ops = await t.run(async (ctx) => ctx.db.query("operations").collect());
    expect(ops.at(-2)).toMatchObject({
      kind: "update",
      rootKind: "teamMember",
      patch: { archivedAt: null, role: "member" },
    });
  });

  it("refuses non-managers, taken keys and unknown rows", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const alice = t.withIdentity(s.alice.identity);
    const olivia = t.withIdentity(s.olivia.identity);
    const w = { workspaceId: s.workspaceId };
    await expect(
      alice.mutation(api.teams.addTeamMember, {
        ...w,
        teamId: s.teamA,
        memberId: s.carol.memberId,
      }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      olivia.mutation(api.teams.createTeam, { ...w, name: "Dup", key: "TMA" }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    await expect(
      olivia.mutation(api.teams.removeTeamMember, {
        ...w,
        teamId: s.teamB,
        memberId: s.alice.memberId,
      }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    // A member may leave on their own.
    await alice.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });
  });

  it("mutations write the operations of the table", async () => {
    const t = newTest();
    const olivia = t.withIdentity(identityFor("olivia@example.com"));

    type Op = Doc<"operations">;
    /** The operations the call wrote, in write order. */
    const written = async (call: () => Promise<unknown>): Promise<Op[]> => {
      const before = (await t.run((ctx) => ctx.db.query("operations").collect())).length;
      await call();
      return (await t.run((ctx) => ctx.db.query("operations").collect())).slice(before);
    };
    /** The `rev` of a synced root row, read after the write. */
    const revOf = (table: "workspaces" | "members" | "teams" | "teamMembers", id: string) =>
      t.run(async (ctx) => {
        const row = await ctx.db
          .query(table)
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row!.rev;
      });
    /** Asserts one operation and that its `rootRev` is the root's current `rev`. */
    const expectOp = async (
      op: Op | undefined,
      table: "workspaces" | "members" | "teams" | "teamMembers",
      rootKind: string,
      scopeKey: string,
      kind: string,
      patch: Record<string, unknown>,
    ) => {
      expect(op).toBeDefined();
      expect(op).toMatchObject({ rootKind, scopeKey, kind });
      expect(op!.rootRev).toBe(await revOf(table, op!.rootId));
      expect(op!.patch).toMatchObject(patch);
      return op!;
    };

    // createWorkspace: exactly three operations, none for the workspaces row.
    const create = {
      name: "Rumik Studio",
      slug: "rumik",
      issuePrefix: "RMK",
      timezone: "UTC",
      displayName: "Olivia",
      firstTeam: { name: "Team A", key: "TMA" },
    };
    let workspaceId = "";
    const createOps = await written(async () => {
      workspaceId = (await olivia.mutation(api.workspaces.createWorkspace, create)).workspaceId;
    });
    // member, team, teamMember and the 7 default statuses of the first team (issue 11).
    expect(createOps).toHaveLength(10);
    expect(createOps.map((o) => o.rootKind).sort()).toEqual([
      "member",
      "status",
      "status",
      "status",
      "status",
      "status",
      "status",
      "status",
      "team",
      "teamMember",
    ]);
    expect(createOps.some((o) => o.rootKind === "workspace")).toBe(false);
    const byKind = (ops: Op[], k: string) => ops.find((o) => o.rootKind === k);
    const mCreate = await expectOp(
      byKind(createOps, "member"),
      "members",
      "member",
      "ws",
      "create",
      {
        role: "owner",
      },
    );
    expect(mCreate.patch).not.toHaveProperty("email");
    expect(mCreate.patch).not.toHaveProperty("userId");
    const oliviaId = mCreate.rootId;
    const teamOp = await expectOp(byKind(createOps, "team"), "teams", "team", "ws", "create", {});
    await expectOp(
      byKind(createOps, "teamMember"),
      "teamMembers",
      "teamMember",
      `team:${teamOp.rootId}`,
      "create",
      { role: "lead" },
    );
    const teamA = teamOp.rootId;
    const w = { workspaceId };

    // Members Alice, Bob and Carol are raw inserts, so no operation exists for them.
    const person = async (name: string, role: "member" | "admin") =>
      t.run(async (ctx) => {
        const id = newLogicalId();
        const now = Date.now();
        await ctx.db.insert("members", {
          id,
          workspaceId,
          scopeKey: "ws",
          rev: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: { kind: "system", id: "system" },
          userId: `test|${name}`,
          email: `${name}@example.com`,
          role,
          status: "active",
          accessVersion: 1,
          displayName: name,
        });
        return id;
      });
    const alice = await person("alice", "member");
    const bob = await person("bob", "member");

    // updateWorkspace: one workspace update, none when nothing changed.
    const upd = await written(() =>
      olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed", timezone: "UTC" }),
    );
    expect(upd).toHaveLength(1);
    await expectOp(upd[0], "workspaces", "workspace", "ws", "update", { name: "Renamed" });
    expect(upd[0]!.rootId).toBe(workspaceId);
    expect(
      await written(() =>
        olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed" }),
      ),
    ).toHaveLength(0);

    // Member changes: one member update carrying the changed field and accessVersion.
    const memberOp = async (
      call: () => Promise<unknown>,
      id: string,
      patch: Record<string, unknown>,
    ) => {
      const ops = await written(call);
      expect(ops).toHaveLength(1);
      const op = await expectOp(ops[0], "members", "member", "ws", "update", {
        ...patch,
        accessVersion: expect.any(Number),
      });
      expect(op.rootId).toBe(id);
      expect(op.patch).not.toHaveProperty("email");
      expect(op.patch).not.toHaveProperty("userId");
    };
    await memberOp(
      () => olivia.mutation(api.members.updateMemberRole, { ...w, memberId: bob, role: "admin" }),
      bob,
      { role: "admin" },
    );
    await memberOp(() => olivia.mutation(api.members.suspendMember, { ...w, memberId: bob }), bob, {
      status: "suspended",
    });
    await memberOp(
      () => olivia.mutation(api.members.reactivateMember, { ...w, memberId: bob }),
      bob,
      { status: "active" },
    );

    // createTeam: team create, lead teamMember create, creator member update, 7 status creates.
    const ct = await written(() =>
      olivia.mutation(api.teams.createTeam, { ...w, name: "Team B", key: "TMB" }),
    );
    expect(ct).toHaveLength(10);
    expect(ct.filter((o) => o.rootKind === "status")).toHaveLength(7);
    const teamB = (await expectOp(byKind(ct, "team"), "teams", "team", "ws", "create", {})).rootId;
    await expectOp(
      byKind(ct, "teamMember"),
      "teamMembers",
      "teamMember",
      `team:${teamB}`,
      "create",
      {
        role: "lead",
      },
    );
    const creator = await expectOp(byKind(ct, "member"), "members", "member", "ws", "update", {
      accessVersion: expect.any(Number),
    });
    expect(creator.rootId).toBe(oliviaId);

    // updateTeam.
    const ut = await written(() =>
      olivia.mutation(api.teams.updateTeam, { ...w, teamId: teamB, name: "Team B2", key: "TBX" }),
    );
    expect(ut).toHaveLength(1);
    await expectOp(ut[0], "teams", "team", "ws", "update", { name: "Team B2", key: "TBX" });

    // addTeamMember (create), setTeamMemberRole, removeTeamMember, then the archived-row revival.
    const base = { ...w, teamId: teamB, memberId: alice };
    const teamMemberOps = async (
      call: () => Promise<unknown>,
      kind: string,
      patch: Record<string, unknown>,
      exact?: Record<string, unknown>,
    ) => {
      const ops = await written(call);
      expect(ops).toHaveLength(2);
      const tm = await expectOp(
        byKind(ops, "teamMember"),
        "teamMembers",
        "teamMember",
        `team:${teamB}`,
        kind,
        patch,
      );
      if (exact) expect(tm.patch).toEqual(exact);
      const m = await expectOp(byKind(ops, "member"), "members", "member", "ws", "update", {
        accessVersion: expect.any(Number),
      });
      expect(m.rootId).toBe(alice);
      expect(m.patch).not.toHaveProperty("email");
      expect(m.patch).not.toHaveProperty("userId");
      return tm;
    };
    await teamMemberOps(() => olivia.mutation(api.teams.addTeamMember, base), "create", {
      role: "member",
    });
    await teamMemberOps(
      () => olivia.mutation(api.teams.setTeamMemberRole, { ...base, role: "lead" }),
      "update",
      { role: "lead" },
      { role: "lead" },
    );
    const archived = await teamMemberOps(
      () => olivia.mutation(api.teams.removeTeamMember, { ...w, teamId: teamB, memberId: alice }),
      "archive",
      { archivedAt: expect.any(Number) },
    );
    expect(Object.keys(archived.patch)).toEqual(["archivedAt"]);
    await teamMemberOps(
      () => olivia.mutation(api.teams.addTeamMember, base),
      "update",
      { archivedAt: null, role: "member" },
      { archivedAt: null, role: "member" },
    );

    // removeMember: Bob is in team A and team B; both rows are archived, not deleted.
    for (const teamId of [teamA, teamB]) {
      await olivia.mutation(api.teams.addTeamMember, { ...w, teamId, memberId: bob });
    }
    const rm = await written(() =>
      olivia.mutation(api.members.removeMember, { ...w, memberId: bob }),
    );
    expect(rm).toHaveLength(3);
    const mo = await expectOp(byKind(rm, "member"), "members", "member", "ws", "update", {
      status: "removed",
      accessVersion: expect.any(Number),
    });
    expect(mo.rootId).toBe(bob);
    const archives = rm.filter((o) => o.rootKind === "teamMember");
    expect(archives).toHaveLength(2);
    const bobRows = await t.run(async (ctx) =>
      (await ctx.db.query("teamMembers").collect()).filter((r) => r.memberId === bob),
    );
    expect(bobRows).toHaveLength(2);
    for (const row of bobRows) {
      expect(row.archivedAt).toEqual(expect.any(Number));
      const op = archives.find((o) => o.rootId === row.id);
      expect(op).toBeDefined();
      await expectOp(op, "teamMembers", "teamMember", `team:${row.teamId}`, "archive", {
        archivedAt: row.archivedAt,
      });
    }
  });
});
