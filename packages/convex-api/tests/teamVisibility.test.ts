import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { feedSetup } from "./feed";
import { newTest, seedWorkspace } from "./helpers";

describe("teamVisibility", () => {
  it("teamVisibility hides team B from non-members", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) =>
      t.withIdentity(p.identity);
    const args = { workspaceId: s.workspaceId };

    // Alice (team A only): she reads B's roster (every member does), never B's work.
    const alice = as(s.alice);
    const aliceB = await alice.query(api.teams.listTeamMembers, { ...args, teamId: s.teamB });
    expect(aliceB.map((row) => row.displayName).sort()).toEqual(["Bob", "Olivia"]);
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

  it("teamVisibility hides team B from the feed", async () => {
    const { t, s, w, as, olivia, heads, pull, bootstrap, bootstrapAll, issue } = await feedSetup();
    const scopeB = `team:${s.teamB}`;
    const secret = await issue(olivia, s.teamB, { title: "secret B issue" });
    const label = await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: newLogicalId(),
      scopeKey: scopeB,
      name: "b only",
      color: "#123456",
    });

    // Every operation of B in the log: the proof that there is something to hide.
    const bOps = await t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((op) => op.scopeKey === scopeB),
    );
    expect(bOps.length).toBeGreaterThan(5);

    const feedOf = async (who: ReturnType<typeof as>) => {
      const h = await heads(who);
      // A client that holds every scope it may and asks for everything from the start.
      const cursors = Object.fromEntries(Object.keys(h.heads).map((key) => [key, 0]));
      const result = await pull(who, h.accessVersion, cursors);
      if (result.kind !== "ok") throw new Error("expected ok");
      return { heads: h.heads, scopes: result.scopes };
    };
    const touchesB = (feed: Awaited<ReturnType<typeof feedOf>>) =>
      feed.scopes.some((scope) =>
        scope.ops.some(
          (op) =>
            op.scopeKey === scopeB ||
            op.fromScopeKey === scopeB ||
            JSON.stringify(op.patch).includes(secret) ||
            JSON.stringify(op.patch).includes(label.labelId),
        ),
      );

    // Alice (team A only) and Carol (admin, in no team, so B is readable but not warm): nothing of B.
    for (const person of [s.alice, s.carol]) {
      const who = as(person);
      const feed = await feedOf(who);
      expect(Object.keys(feed.heads)).not.toContain(scopeB);
      expect(touchesB(feed)).toBe(false);
      await expect(bootstrap(who, scopeB)).rejects.toMatchObject({ data: { code: "ACCESS_LOST" } });
      // The rows of ws and A that she bootstraps hold no row of B either.
      for (const scopeKey of Object.keys(feed.heads)) {
        const rows = (await bootstrapAll(who, scopeKey)).rows;
        expect(JSON.stringify(rows)).not.toContain(secret);
        expect(JSON.stringify(rows)).not.toContain(label.labelId);
      }
    }

    // Bob (A and B) and Olivia (owner, leads both) are warm in B and receive its operations.
    for (const person of [s.bob, s.olivia]) {
      const who = as(person);
      const feed = await feedOf(who);
      expect(Object.keys(feed.heads)).toContain(scopeB);
      expect(touchesB(feed)).toBe(true);
      const rows = (await bootstrapAll(who, scopeB)).rows;
      expect(rows.some((entry) => entry.row.id === secret)).toBe(true);
    }
  });
});
