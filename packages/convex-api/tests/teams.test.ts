import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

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
});
