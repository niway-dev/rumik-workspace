import { newLogicalId } from "@rumik/domain/scope";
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

  it("teamVisibility hides team B issues", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const alice = t.withIdentity(s.alice.identity);

    const label = await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: newLogicalId(),
      scopeKey: `team:${s.teamB}`,
      name: "b only",
      color: "#123456",
    });
    const project = await olivia.mutation(api.projects.createProject, {
      ...w,
      operationId: newLogicalId(),
      scopeKey: `team:${s.teamB}`,
      name: "b project",
    });
    const issue = await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamB,
      title: "secret",
    });

    // Alice (team A only) gets none of B's rows from any list, and null by key.
    await expect(
      alice.query(api.issues.listTeamIssues, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      alice.query(api.statuses.listStatuses, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(await alice.query(api.issues.getIssueByKey, { ...w, key: issue.key })).toBeNull();
    expect((await alice.query(api.labels.listLabels, w)).map((l) => l.id)).not.toContain(
      label.labelId,
    );
    expect((await alice.query(api.projects.listProjects, w)).map((p) => p.id)).not.toContain(
      project.projectId,
    );
    await expect(
      alice.query(api.issues.listIssueActivity, { ...w, issueId: issue.issueId }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });

    // Olivia and Carol (admin) read them.
    for (const person of [s.olivia, s.carol, s.bob]) {
      const as = t.withIdentity(person.identity);
      expect(await as.query(api.issues.getIssueByKey, { ...w, key: issue.key })).toMatchObject({
        title: "secret",
      });
      expect((await as.query(api.labels.listLabels, w)).map((l) => l.id)).toContain(label.labelId);
    }
  });
});
