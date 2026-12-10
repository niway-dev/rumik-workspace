import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

describe("teamVisibility", () => {
  it("teamVisibility hides team B from non-members", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) =>
      t.withIdentity(p.identity);
    const args = { workspaceId: s.workspaceId };

    // Alice (team A only): no row of B from any query, FORBIDDEN from listTeamMembers(B).
    const alice = as(s.alice);
    await expect(
      alice.query(api.teams.listTeamMembers, { ...args, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const aliceTeams = await alice.query(api.teams.listTeams, args);
    expect(aliceTeams.find((team) => team.teamId === s.teamB)).toMatchObject({
      isMember: false,
      myRole: null,
    });
    expect(aliceTeams.find((team) => team.teamId === s.teamA)).toMatchObject({
      isMember: true,
      myRole: "member",
    });
    const aliceRows = await t.run(async (ctx) => {
      // The RLS reader a guarded query would use is exercised by listTeamMembers above; here the
      // raw table only proves that B has rows to hide.
      return await ctx.db.query("teamMembers").collect();
    });
    expect(aliceRows.filter((row) => row.teamId === s.teamB)).toHaveLength(2);
    const aliceA = await alice.query(api.teams.listTeamMembers, { ...args, teamId: s.teamA });
    expect(aliceA.map((row) => row.displayName).sort()).toEqual(["Alice", "Bob", "Olivia"]);

    // Olivia (owner), Carol (admin, no team) and Bob (member of B) read B's rows.
    for (const person of [s.olivia, s.carol, s.bob]) {
      const rows = await as(person).query(api.teams.listTeamMembers, { ...args, teamId: s.teamB });
      expect(rows.map((row) => row.displayName).sort()).toEqual(["Bob", "Olivia"]);
    }
    const carolTeams = await as(s.carol).query(api.teams.listTeams, args);
    expect(carolTeams.find((team) => team.teamId === s.teamB)).toMatchObject({ isMember: false });
  });
});
