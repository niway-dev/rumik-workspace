import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

const code = (c: string) => ({ data: { code: c } });

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const olivia = t.withIdentity(s.olivia.identity);
  const w = { workspaceId: s.workspaceId };
  return {
    t,
    s,
    w,
    olivia,
    alice: t.withIdentity(s.alice.identity),
    bob: t.withIdentity(s.bob.identity),
    carol: t.withIdentity(s.carol.identity),
  };
}

const memberRow = (t: TestConvex, memberId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first(),
  );
const teamRows = (t: TestConvex, teamId: string, memberId: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("teamMembers").collect()).filter(
      (row) => row.teamId === teamId && row.memberId === memberId,
    ),
  );
const requestRows = (t: TestConvex) => t.run((ctx) => ctx.db.query("teamJoinRequests").collect());
const opCount = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);

describe("join requests", () => {
  it("joinRequests are private and approval adds the member", async () => {
    const { t, s, w, olivia, alice, bob, carol } = await setup();
    // Bob becomes a plain lead of team B (not an admin); Alice asks to join B.
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
      role: "lead",
    });
    const { requestId } = await alice.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
      message: "  let me in ",
    });

    // The requester sees it, without decidedBy.
    const mine = await alice.query(api.joinRequests.listMyJoinRequests, w);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      requestId,
      teamId: s.teamB,
      teamName: "Team B",
      status: "pending",
      message: "let me in",
    });
    expect(mine[0]).not.toHaveProperty("decidedBy");

    // The team's lead and admins see it; nobody else does.
    for (const viewer of [bob, olivia, carol]) {
      const list = await viewer.query(api.joinRequests.listTeamJoinRequests, {
        ...w,
        teamId: s.teamB,
      });
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        requestId,
        memberId: s.alice.memberId,
        displayName: "Alice",
        message: "let me in",
      });
    }
    await expect(
      alice.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await bob.query(api.joinRequests.listMyJoinRequests, w)).toEqual([]);
    expect(await carol.query(api.joinRequests.listMyJoinRequests, w)).toEqual([]);

    // A lead of another team cannot decide it (Carol asks A; Bob leads B only).
    const carolRequest = await carol.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamA,
    });
    await expect(
      bob.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: carolRequest.requestId,
        approve: true,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));

    // Approval adds the team row and raises the access version by exactly 1.
    const before = await memberRow(t, s.alice.memberId);
    const opsBefore = await opCount(t);
    await bob.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve: true });
    const after = await memberRow(t, s.alice.memberId);
    expect(after!.accessVersion).toBe(before!.accessVersion + 1);
    expect(after!.rev).toBe(before!.rev + 1);
    const [row] = await teamRows(t, s.teamB, s.alice.memberId);
    expect(row).toMatchObject({ role: "member", scopeKey: `team:${s.teamB}` });
    expect(await opCount(t)).toBe(opsBefore + 2);

    const decided = await alice.query(api.joinRequests.listMyJoinRequests, w);
    expect(decided[0]).toMatchObject({ status: "approved" });
    expect(decided[0].decidedAt).toBeTypeOf("number");
    expect(decided[0]).not.toHaveProperty("decidedBy");
    const stored = (await requestRows(t)).find((r) => r.id === requestId)!;
    expect(stored.decidedBy).toBe(s.bob.memberId);
    // Only pending requests are listed for the team.
    expect(
      await bob.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamB }),
    ).toEqual([]);
    // Alice can now read team B through the guard.
    const teams = await alice.query(api.teams.listTeams, w);
    expect(teams.find((team) => team.teamId === s.teamB)!.isMember).toBe(true);
  });

  it("joinRequests refuse duplicates and outsiders", async () => {
    const { t, s, w, olivia, alice, bob, carol } = await setup();
    const request = (as: typeof alice, teamId: string, message?: string) =>
      as.mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId, message });
    const decide = (as: typeof alice, requestId: string, approve: boolean) =>
      as.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve });

    // Already in the team; unknown and archived teams.
    await expect(request(alice, s.teamA)).rejects.toMatchObject(code("ALREADY_MEMBER"));
    await expect(request(alice, "nope")).rejects.toMatchObject(code("NOT_FOUND"));
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: Date.now() });
    });
    await expect(request(alice, s.teamB)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      olivia.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: undefined });
    });

    // Message length: 501 refused, 500 plus spaces accepted (trimmed), empty omitted.
    await expect(request(alice, s.teamB, "x".repeat(501))).rejects.toMatchObject(
      code("VALIDATION"),
    );
    const padded = await request(alice, s.teamB, `  ${"x".repeat(500)}  `);
    expect((await requestRows(t)).find((r) => r.id === padded.requestId)!.message).toBe(
      "x".repeat(500),
    );
    // A second pending request for the same team is a CONFLICT.
    await expect(request(alice, s.teamB)).rejects.toMatchObject(code("CONFLICT"));

    // Cancel: someone else's request is NOT_FOUND; the owner's deletes the row; then ask again.
    await expect(
      bob.mutation(api.joinRequests.cancelJoinRequest, { ...w, requestId: padded.requestId }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    await alice.mutation(api.joinRequests.cancelJoinRequest, { ...w, requestId: padded.requestId });
    expect(await requestRows(t)).toHaveLength(0);
    const second = await request(alice, s.teamB, "   ");
    expect((await requestRows(t))[0]).not.toHaveProperty("message");

    // Decline, then ask again; a decided request cannot be cancelled or decided again.
    const versionDeclined = (await memberRow(t, s.alice.memberId))!.accessVersion;
    await olivia.mutation(api.joinRequests.decideJoinRequest, {
      ...w,
      requestId: second.requestId,
      approve: false,
    });
    expect((await memberRow(t, s.alice.memberId))!.accessVersion).toBe(versionDeclined);
    expect(await teamRows(t, s.teamB, s.alice.memberId)).toHaveLength(0);
    await expect(
      alice.mutation(api.joinRequests.cancelJoinRequest, { ...w, requestId: second.requestId }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(decide(olivia, second.requestId, true)).rejects.toMatchObject(code("CONFLICT"));
    const third = await request(alice, s.teamB);

    // The requester joined the team another way: ALREADY_MEMBER, and the request stays pending.
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    await expect(decide(olivia, third.requestId, true)).rejects.toMatchObject(
      code("ALREADY_MEMBER"),
    );
    expect((await requestRows(t)).find((r) => r.id === third.requestId)!.status).toBe("pending");

    // A former member (archived row) asks again; approval revives the row as `member`.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    expect(await teamRows(t, s.teamB, s.alice.memberId)).toMatchObject([
      { archivedAt: expect.any(Number) },
    ]);
    // The old request (still pending) can now be approved; it revives the archived row.
    const versionBefore = (await memberRow(t, s.alice.memberId))!.accessVersion;
    await decide(carol, third.requestId, true);
    const revived = await teamRows(t, s.teamB, s.alice.memberId);
    expect(revived).toHaveLength(1);
    expect(revived[0].archivedAt).toBeUndefined();
    expect(revived[0].role).toBe("member");
    expect((await memberRow(t, s.alice.memberId))!.accessVersion).toBe(versionBefore + 1);

    // A lead of A cannot list B's requests.
    await expect(
      alice.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamA }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
      role: "lead",
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    await expect(
      bob.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));

    // A suspended member cannot ask (the guard refuses), and a suspended requester cannot be decided.
    const carolRequest = await request(carol, s.teamA);
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.carol.memberId });
    await expect(request(carol, s.teamB)).rejects.toMatchObject(code("MEMBER_REVOKED"));
    await expect(decide(olivia, carolRequest.requestId, true)).rejects.toMatchObject(
      code("MEMBER_REVOKED"),
    );
    // An unknown or foreign request id is NOT_FOUND before any permission check.
    await expect(decide(alice, "nope", true)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      alice.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: carolRequest.requestId,
        approve: true,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("writes no operations for requests, declines and cancels, and clears a removed requester's request", async () => {
    const { t, s, w, olivia, alice } = await setup();
    const before = await opCount(t);
    const a = await alice.mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId: s.teamB });
    await alice.mutation(api.joinRequests.cancelJoinRequest, { ...w, requestId: a.requestId });
    const b = await alice.mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId: s.teamB });
    await olivia.mutation(api.joinRequests.decideJoinRequest, {
      ...w,
      requestId: b.requestId,
      approve: false,
    });
    expect(await opCount(t)).toBe(before);

    // A request left by a member who was removed can be declined, but not approved.
    const c = await alice.mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId: s.teamB });
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.alice.memberId });
    await expect(
      olivia.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: c.requestId,
        approve: true,
      }),
    ).rejects.toMatchObject(code("MEMBER_REVOKED"));
    await olivia.mutation(api.joinRequests.decideJoinRequest, {
      ...w,
      requestId: c.requestId,
      approve: false,
    });
    expect(
      await olivia.query(api.joinRequests.listTeamJoinRequests, { ...w, teamId: s.teamB }),
    ).toEqual([]);

    // A request of another workspace is NOT_FOUND for cancel and decide.
    const other = t.withIdentity(identityFor("zed@example.com"));
    const { workspaceId: otherWs } = await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Z", key: "ZZ" },
    });
    const foreignTeam = await t.run(
      async (ctx) => (await ctx.db.query("teams").collect()).find((team) => team.key === "ZZ")!,
    );
    const zedMember = await t.run(
      async (ctx) =>
        (await ctx.db.query("members").collect()).find((m) => m.workspaceId === otherWs)!,
    );
    const foreignRequestId = await t.run(async (ctx) => {
      await ctx.db.insert("teamJoinRequests", {
        id: "01900000-0000-7000-8000-00000000f001",
        workspaceId: otherWs,
        teamId: foreignTeam.id,
        memberId: zedMember.id,
        status: "pending",
        createdAt: Date.now(),
      });
      return "01900000-0000-7000-8000-00000000f001";
    });
    await expect(
      olivia.mutation(api.joinRequests.cancelJoinRequest, { ...w, requestId: foreignRequestId }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      olivia.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: foreignRequestId,
        approve: true,
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("approval writes one teamMember operation and one member update with new revs", async () => {
    const { t, s, w, olivia, bob } = await setup();
    // Bob is in A and B; drop him from B so his row is archived, then ask again.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    const { requestId } = await bob.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
    });
    const [archived] = await teamRows(t, s.teamB, s.bob.memberId);
    const memberBefore = await memberRow(t, s.bob.memberId);
    const opsBefore = await t.run((ctx) => ctx.db.query("operations").collect());
    await olivia.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve: true });
    const fresh = (await t.run((ctx) => ctx.db.query("operations").collect())).filter(
      (op) => !opsBefore.some((old) => old._id === op._id),
    );
    expect(fresh).toHaveLength(2);
    const teamOp = fresh.find((op) => op.rootKind === "teamMember")!;
    expect(teamOp).toMatchObject({
      kind: "update",
      rootId: archived.id,
      rootRev: archived.rev + 1,
      scopeKey: `team:${s.teamB}`,
      patch: { archivedAt: null, role: "member" },
    });
    const memberOp = fresh.find((op) => op.rootKind === "member")!;
    expect(memberOp).toMatchObject({
      kind: "update",
      rootId: s.bob.memberId,
      rootRev: memberBefore!.rev + 1,
      scopeKey: "ws",
      patch: { accessVersion: memberBefore!.accessVersion + 1 },
    });
  });
});
