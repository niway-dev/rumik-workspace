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
    const base = { workspaceId: s.workspaceId, teamId: s.teamB, memberId: s.alice.memberId };
    const version = async () => (await rows(t, s.alice.memberId)).member!.accessVersion;

    const v0 = await version();
    await olivia.mutation(api.teams.addTeamMember, base);
    expect(await version()).toBe(v0 + 1);
    await expect(olivia.mutation(api.teams.addTeamMember, base)).rejects.toMatchObject({
      data: { code: "ALREADY_MEMBER" },
    });
    await olivia.mutation(api.teams.setTeamMemberRole, { ...base, role: "lead" });
    expect(await version()).toBe(v0 + 2);

    const before = await rows(t, s.alice.memberId);
    await olivia.mutation(api.teams.setTeamMemberRole, { ...base, role: "lead" });
    const after = await rows(t, s.alice.memberId);
    expect(after.member!.accessVersion).toBe(before.member!.accessVersion);
    expect(after.ops).toBe(before.ops);

    await olivia.mutation(api.teams.removeTeamMember, {
      workspaceId: s.workspaceId,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    expect(await version()).toBe(v0 + 3);

    // Revival clears archivedAt and writes an update, not a second row.
    await olivia.mutation(api.teams.addTeamMember, base);
    expect(await version()).toBe(v0 + 4);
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
