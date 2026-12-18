import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { BOOTSTRAP_TABLES } from "../convex/lib/rootKinds";
import { feedSetup } from "./feed";
import { identityFor } from "./helpers";

/** AC2, AC4 and AC5: a team's roster lives in `ws`, readable by every member; its work stays private. */

type Setup = Awaited<ReturnType<typeof feedSetup>>;
type Caller = ReturnType<Setup["as"]>;

/** The operations of every warm scope a member can pull from the start, by scope. */
async function feedOf(x: Setup, who: Caller) {
  const { accessVersion, heads } = await x.heads(who);
  const cursors = Object.fromEntries(Object.keys(heads).map((key) => [key, 0]));
  const result = await x.pull(who, accessVersion, cursors);
  if (result.kind !== "ok") throw new Error("expected ok");
  return result.scopes;
}

const rosterOps = (scopes: Awaited<ReturnType<typeof feedOf>>, scope: string) =>
  (scopes.find((entry) => entry.scopeKey === scope)?.ops ?? []).filter(
    (op) => op.rootKind === "teamMember",
  );

describe("team rosters live in the ws scope", () => {
  it("BOOTSTRAP_TABLES.ws holds teamMembers and BOOTSTRAP_TABLES.team no longer does", () => {
    expect(BOOTSTRAP_TABLES.ws).toContain("teamMembers");
    expect(BOOTSTRAP_TABLES.team).not.toContain("teamMembers");
  });

  it("every writer appends its operation in ws and stores the row with the ws scope", async () => {
    const x = await feedSetup();
    const { t, s, w, as, olivia } = x;
    const alice = as(s.alice);

    // create (a member joins B), role change, archive, revive
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
      role: "lead",
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    // acceptInvitation
    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "newbie@example.com",
      role: "member",
      teamIds: [s.teamA],
    });
    await t
      .withIdentity(identityFor("newbie@example.com"))
      .mutation(api.invitations.acceptInvitation, { token });
    // join approval
    const { requestId } = await as(s.carol).mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
    });
    await olivia.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve: true });
    // removeMember archives each live row of the member (Bob is in A and B)
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.bob.memberId });

    const ops = (await x.operations()).filter((op) => op.rootKind === "teamMember");
    expect(new Set(ops.map((op) => op.kind))).toEqual(new Set(["create", "update", "archive"]));
    expect(new Set(ops.map((op) => op.scopeKey))).toEqual(new Set(["ws"]));

    const rows = await t.run((ctx) => ctx.db.query("teamMembers").collect());
    expect(new Set(rows.map((row) => row.scopeKey))).toEqual(new Set(["ws"]));

    // A member of another team (Alice, in A) pulls every one of them from ws, none from a team.
    const feed = await feedOf(x, alice);
    expect(rosterOps(feed, "ws").length).toBe(ops.length);
    expect(rosterOps(feed, `team:${s.teamA}`)).toEqual([]);
  });

  it("a fresh bootstrap of ws carries every roster row; a team bootstrap carries none", async () => {
    const x = await feedSetup();
    const { s, as } = x;
    const alice = as(s.alice);

    const ws = await x.bootstrapAll(alice, "ws");
    const roster = ws.rows.filter((entry) => entry.table === "teamMembers");
    // Olivia leads A and B, Alice is in A, Bob is in A and B: five rows, B's two included.
    expect(roster).toHaveLength(5);
    expect(roster.filter((entry) => entry.row.teamId === s.teamB)).toHaveLength(2);

    const team = await x.bootstrapAll(alice, `team:${s.teamA}`);
    expect(team.rows.filter((entry) => entry.table === "teamMembers")).toEqual([]);
  });
});

describe("the move does not widen the guard (AC4)", () => {
  it("a member outside a team reads its roster and none of its work", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    const alice = as(s.alice);
    await x.issue(olivia, s.teamB, { title: "only B" });

    const roster = await alice.query(api.teams.listTeamMembers, { ...w, teamId: s.teamB });
    expect(roster.map((row) => row.memberId).sort()).toEqual(
      [s.olivia.memberId, s.bob.memberId].sort(),
    );
    await expect(
      alice.query(api.issues.listTeamIssues, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      alice.query(api.statuses.listStatuses, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(x.bootstrap(alice, `team:${s.teamB}`)).rejects.toMatchObject({
      data: { code: "ACCESS_LOST" },
    });
  });
});

describe("teams:listTeamMembers (AC5)", () => {
  it("answers any active member for any team: name, team role and member status, never the email", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });

    for (const who of [s.alice, s.carol, s.olivia]) {
      const rows = await as(who).query(api.teams.listTeamMembers, { ...w, teamId: s.teamB });
      expect(rows).toEqual([
        { memberId: s.bob.memberId, displayName: "Bob", role: "member", status: "suspended" },
        { memberId: s.olivia.memberId, displayName: "Olivia", role: "lead", status: "active" },
      ]);
      expect(JSON.stringify(rows)).not.toContain("@");
    }
  });

  it("refuses a suspended caller and an unknown team", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.alice.memberId });
    await expect(
      as(s.alice).query(api.teams.listTeamMembers, { ...w, teamId: s.teamA }),
    ).rejects.toMatchObject({ data: { code: "MEMBER_REVOKED" } });
    await expect(
      as(s.carol).query(api.teams.listTeamMembers, { ...w, teamId: "nope" }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });

  it("never lists a removed member", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.bob.memberId });
    const rows = await as(s.alice).query(api.teams.listTeamMembers, { ...w, teamId: s.teamA });
    expect(rows.map((row) => row.memberId)).not.toContain(s.bob.memberId);
  });
});
