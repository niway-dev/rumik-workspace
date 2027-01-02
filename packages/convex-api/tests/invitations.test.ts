import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { MAX_PENDING_INVITATIONS } from "../convex/model/invitations";
import { hashToken, newInviteToken } from "../convex/lib/tokens";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

const code = (c: string) => ({ data: { code: c } });
const DAY = 24 * 60 * 60 * 1000;

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const olivia = t.withIdentity(s.olivia.identity);
  const w = { workspaceId: s.workspaceId };
  return { t, s, olivia, w };
}

async function setup2() {
  const base = await setup();
  return { ...base, alice: base.t.withIdentity(base.s.alice.identity) };
}

const invitationRows = (t: TestConvex) => t.run((ctx) => ctx.db.query("invitations").collect());
const opCount = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);
const memberByEmail = (t: TestConvex, email: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("members").collect()).filter((member) => member.email === email),
  );

describe("tokens", () => {
  it("newInviteToken is URL-safe and hashToken is a stable SHA-256 hex", async () => {
    const token = newInviteToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newInviteToken()).not.toBe(token);
    const hash = await hashToken("abc");
    expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("invitations", () => {
  it("invitations store only the token hash", async () => {
    const { t, olivia, w } = await setup();
    const { invitationId, token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "ana@example.com",
      role: "member",
      teamIds: [],
    });
    const rows = await invitationRows(t);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.id).toBe(invitationId);
    expect(row.tokenHash).toBe(await hashToken(token));
    expect(row.tokenHash).not.toBe(token);
    for (const value of Object.values(row)) expect(value).not.toBe(token);
  });

  it("invitations bind to the verified email", async () => {
    const { t, s, olivia, w } = await setup();
    const invite = (email: string, teamIds: string[] = [], role: "admin" | "member" = "member") =>
      olivia.mutation(api.invitations.createInvitation, { ...w, email, role, teamIds });
    const accept = (email: string, token: string, name?: string | null) =>
      t
        .withIdentity({ ...identityFor(email), name: name === undefined ? "Ana" : name })
        .mutation(api.invitations.acceptInvitation, { token });

    // Case-insensitive match; member, team rows and operations are written.
    const ana = await invite("  Ana@Example.com ", [s.teamA, s.teamB]);
    const bobAttempt = accept("bob@example.com", ana.token);
    await expect(bobAttempt).rejects.toMatchObject(code("FORBIDDEN"));
    expect((await invitationRows(t))[0].acceptedAt).toBeUndefined();

    const opsBefore = (await t.run((ctx) => ctx.db.query("operations").collect())).length;
    const accepted = await accept("ana@example.com", ana.token);
    expect(accepted).toEqual({ workspaceId: s.workspaceId, slug: "rumik" });
    const [anaMember] = await memberByEmail(t, "ana@example.com");
    expect(anaMember).toMatchObject({
      role: "member",
      status: "active",
      accessVersion: 1,
      displayName: "Ana",
      userId: identityFor("ana@example.com").tokenIdentifier,
      workspaceId: s.workspaceId,
    });
    const teamRows = await t.run(async (ctx) =>
      (await ctx.db.query("teamMembers").collect()).filter((row) => row.memberId === anaMember.id),
    );
    expect(teamRows.map((row) => row.teamId).sort()).toEqual([s.teamA, s.teamB].sort());
    expect(teamRows.every((row) => row.role === "member")).toBe(true);
    const opsAfter = await t.run((ctx) => ctx.db.query("operations").collect());
    expect(opsAfter.length).toBe(opsBefore + 3);
    const memberOp = opsAfter.find((op) => op.rootId === anaMember.id)!;
    expect(memberOp).toMatchObject({ kind: "create", rootKind: "member", rootRev: 1 });
    expect(memberOp.actor).toEqual({ kind: "member", id: anaMember.id });
    expect(memberOp.patch).not.toHaveProperty("email");
    expect(memberOp.patch).not.toHaveProperty("userId");
    await expect(accept("ana@example.com", ana.token)).rejects.toMatchObject(code("NOT_FOUND"));
    expect(await accept("zzz@example.com", "not-a-token").catch((e) => e.data.code)).toBe(
      "NOT_FOUND",
    );

    // A team archived between invite and accept is skipped.
    const dan = await invite("dan@example.com", [s.teamA, s.teamB]);
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: Date.now() });
    });
    await accept("dan@example.com", dan.token);
    const [danMember] = await memberByEmail(t, "dan@example.com");
    const danTeams = await t.run(async (ctx) =>
      (await ctx.db.query("teamMembers").collect()).filter((r) => r.memberId === danMember.id),
    );
    expect(danTeams.map((r) => r.teamId)).toEqual([s.teamA]);
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: undefined });
    });
  });

  it("refuses an active or suspended member opening an invitation", async () => {
    const { t, s, olivia, w } = await setup();
    // Seed a pending invitation for an email that belongs to a member who joined afterwards.
    const early = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "eve@example.com",
      role: "member",
      teamIds: [s.teamA],
    });
    const eveRow = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("members", {
        id: "01900000-0000-7000-8000-0000000000e1",
        workspaceId: s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        userId: identityFor("eve@example.com").tokenIdentifier,
        email: "eve@example.com",
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Eve",
      });
      return (await ctx.db.query("members").collect()).find((m) => m.email === "eve@example.com")!;
    });
    const eve = t.withIdentity(identityFor("eve@example.com"));

    // Active: ALREADY_MEMBER and the invitation stays pending.
    await expect(
      eve.mutation(api.invitations.acceptInvitation, { token: early.token }),
    ).rejects.toMatchObject(code("ALREADY_MEMBER"));
    expect((await invitationRows(t))[0].acceptedAt).toBeUndefined();
    expect(await memberByEmail(t, "eve@example.com")).toHaveLength(1);

    // Expired is checked before ALREADY_MEMBER.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect())[0];
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    await expect(
      eve.mutation(api.invitations.acceptInvitation, { token: early.token }),
    ).rejects.toMatchObject(code("FORBIDDEN"));

    // Suspended: MEMBER_REVOKED. Re-open the window first.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect())[0];
      await ctx.db.patch(row._id, { expiresAt: Date.now() + DAY });
      await ctx.db.patch(eveRow._id, { status: "suspended" });
    });
    await expect(
      eve.mutation(api.invitations.acceptInvitation, { token: early.token }),
    ).rejects.toMatchObject(code("MEMBER_REVOKED"));
    // An admin inviting the suspended member's email is refused too.
    await expect(
      olivia.mutation(api.invitations.createInvitation, {
        ...w,
        email: "eve@example.com",
        role: "member",
        teamIds: [],
      }),
    ).rejects.toMatchObject(code("ALREADY_MEMBER"));
  });

  it("derives the display name from the email when the identity has none", async () => {
    const { t, olivia, w } = await setup();
    const long = `${"x".repeat(100)}@example.com`;
    const a = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "blank@example.com",
      role: "member",
      teamIds: [],
    });
    const b = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: long,
      role: "member",
      teamIds: [],
    });
    await t
      .withIdentity({ ...identityFor("blank@example.com"), name: "  " })
      .mutation(api.invitations.acceptInvitation, { token: a.token });
    await t
      .withIdentity({ ...identityFor(long), name: null as never })
      .mutation(api.invitations.acceptInvitation, { token: b.token });
    expect((await memberByEmail(t, "blank@example.com"))[0].displayName).toBe("blank");
    expect((await memberByEmail(t, long))[0].displayName).toBe("x".repeat(80));
  });

  it("validates, deduplicates and authorizes createInvitation", async () => {
    const { t, s, olivia, w } = await setup();
    const create = (
      args: { email?: string; role?: "admin" | "member"; teamIds?: string[] },
      as = olivia,
    ) =>
      as.mutation(api.invitations.createInvitation, {
        ...w,
        email: "new@example.com",
        role: "member",
        teamIds: [],
        ...args,
      });
    await expect(create({ email: "not-an-email" })).rejects.toMatchObject(code("VALIDATION"));
    const many = Array.from(
      { length: 21 },
      (_, i) => `01900000-0000-7000-8000-${String(900 + i).padStart(12, "0")}`,
    );
    await expect(create({ teamIds: many })).rejects.toMatchObject(code("VALIDATION"));
    await expect(create({ teamIds: [many[0]] })).rejects.toMatchObject(code("NOT_FOUND"));

    // Duplicates collapse before the count; [A, A] gives one team row.
    const dup = await create({ email: "dup@example.com", teamIds: [s.teamA, s.teamA] });
    const row = (await invitationRows(t)).find((r) => r.id === dup.invitationId)!;
    expect(row.teamIds).toEqual([s.teamA]);

    // An admin may invite a member but not an admin; a plain member may invite nobody.
    const carol = t.withIdentity(s.carol.identity);
    await create({ email: "byadmin@example.com" }, carol);
    await expect(create({ role: "admin" }, carol)).rejects.toMatchObject(code("FORBIDDEN"));
    await create({ email: "admin@example.com", role: "admin" });
    const alice = t.withIdentity(s.alice.identity);
    await expect(create({}, alice)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(alice.query(api.invitations.listInvitations, w)).rejects.toMatchObject(
      code("FORBIDDEN"),
    );

    // An archived team cannot be invited into.
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: Date.now() });
    });
    await expect(create({ teamIds: [s.teamB] })).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("re-inviting an email revokes the earlier pending invitation", async () => {
    const { t, olivia, w } = await setup();
    const create = () =>
      olivia.mutation(api.invitations.createInvitation, {
        ...w,
        email: "again@example.com",
        role: "member",
        teamIds: [],
      });
    const first = await create();
    const second = await create();
    expect(await t.query(api.invitations.previewInvitation, { token: first.token })).toBeNull();
    expect(
      await t.query(api.invitations.previewInvitation, { token: second.token }),
    ).not.toBeNull();
    const rows = await invitationRows(t);
    expect(rows.find((r) => r.id === first.invitationId)!.revokedAt).toBeDefined();
    expect(rows.find((r) => r.id === second.invitationId)!.revokedAt).toBeUndefined();
    const listed = await olivia.query(api.invitations.listInvitations, w);
    expect(listed.map((i) => i.invitationId)).toEqual([second.invitationId]);
  });

  it("lists pending invitations with team names and the expired flag", async () => {
    const { t, s, olivia, w } = await setup();
    const { invitationId } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "list@example.com",
      role: "member",
      teamIds: [s.teamA, s.teamB],
    });
    await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(team!._id, { archivedAt: Date.now() });
    });
    const [listed] = await olivia.query(api.invitations.listInvitations, w);
    expect(listed).toMatchObject({
      invitationId,
      email: "list@example.com",
      role: "member",
      expired: false,
      invitedBy: s.olivia.memberId,
    });
    expect(listed.teams).toEqual([
      { teamId: s.teamA, name: "Team A", archived: false },
      { teamId: s.teamB, name: "Team B", archived: true },
    ]);
    expect(listed.expiresAt).toBeGreaterThan(Date.now() + 6 * DAY);
    expect(listed).not.toHaveProperty("tokenHash");

    // Expired and unrevoked: still listed, flagged, previewed as expired, refused on accept.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect())[0];
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    const [expired] = await olivia.query(api.invitations.listInvitations, w);
    expect(expired.expired).toBe(true);
  });

  it("previews without revealing the full email or any id", async () => {
    const { t, olivia, w } = await setup();
    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "ana@example.com",
      role: "admin",
      teamIds: [],
    });
    const preview = await t.query(api.invitations.previewInvitation, { token });
    expect(preview).toEqual({
      workspaceName: "Rumik Studio",
      role: "admin",
      invitedByName: "Olivia",
      emailHint: "a***@example.com",
      expired: false,
      teamNames: [],
    });
    const short = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "a@x.io",
      role: "member",
      teamIds: [],
    });
    expect(
      (await t.query(api.invitations.previewInvitation, { token: short.token }))!.emailHint,
    ).toBe("a***@x.io");
    expect(await t.query(api.invitations.previewInvitation, { token: "nope" })).toBeNull();

    await t.run(async (ctx) => {
      const rows = await ctx.db.query("invitations").collect();
      const row = rows.find((r) => r.email === "ana@example.com")!;
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect((await t.query(api.invitations.previewInvitation, { token }))!.expired).toBe(true);
    await expect(
      t
        .withIdentity(identityFor("ana@example.com"))
        .mutation(api.invitations.acceptInvitation, { token }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("previews live team names and excludes archived and foreign teams", async () => {
    const { t, s, olivia, w } = await setup();
    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "teams@example.com",
      role: "member",
      teamIds: [s.teamA, s.teamB],
    });
    await t.run(async (ctx) => {
      const teamB = await ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first();
      await ctx.db.patch(teamB!._id, { archivedAt: Date.now() });
    });
    expect((await t.query(api.invitations.previewInvitation, { token }))!.teamNames).toEqual([
      "Team A",
    ]);

    const other = t.withIdentity(identityFor("zed@example.com"));
    const { workspaceId: otherWs } = await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Foreign", key: "FRN" },
    });
    const foreignTeamId = await t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", otherWs).eq("key", "FRN"))
        .first();
      return team!.id;
    });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect()).find(
        (candidate) => candidate.email === "teams@example.com",
      )!;
      await ctx.db.patch(row._id, { teamIds: [s.teamA, foreignTeamId] });
    });
    expect((await t.query(api.invitations.previewInvitation, { token }))!.teamNames).toEqual([
      "Team A",
    ]);
  });

  it("revokes pending invitations and refuses the rest", async () => {
    const { t, s, olivia, w } = await setup();
    const create = (email: string) =>
      olivia.mutation(api.invitations.createInvitation, {
        ...w,
        email,
        role: "member",
        teamIds: [],
      });
    const a = await create("a@example.com");
    await olivia.mutation(api.invitations.revokeInvitation, { ...w, invitationId: a.invitationId });
    // Already revoked: a no-op.
    await olivia.mutation(api.invitations.revokeInvitation, { ...w, invitationId: a.invitationId });
    expect(await t.query(api.invitations.previewInvitation, { token: a.token })).toBeNull();
    await expect(
      t
        .withIdentity(identityFor("a@example.com"))
        .mutation(api.invitations.acceptInvitation, { token: a.token }),
    ).rejects.toMatchObject(code("NOT_FOUND"));

    // Accepted: CONFLICT.
    const b = await create("b@example.com");
    await t
      .withIdentity(identityFor("b@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: b.token });
    await expect(
      olivia.mutation(api.invitations.revokeInvitation, { ...w, invitationId: b.invitationId }),
    ).rejects.toMatchObject(code("CONFLICT"));

    // Unknown id, or one from another workspace: NOT_FOUND.
    const other = t.withIdentity(identityFor("zed@example.com"));
    const { workspaceId: otherWs } = await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Z", key: "ZZ" },
    });
    const foreign = await other.mutation(api.invitations.createInvitation, {
      workspaceId: otherWs,
      email: "x@example.com",
      role: "member",
      teamIds: [],
    });
    await expect(
      olivia.mutation(api.invitations.revokeInvitation, {
        ...w,
        invitationId: foreign.invitationId,
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      olivia.mutation(api.invitations.revokeInvitation, { ...w, invitationId: "nope" }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("a removed member can be re-invited and gets a new member row", async () => {
    const { t, s, olivia, w } = await setup();
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.alice.memberId });
    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "alice@example.com",
      role: "member",
      teamIds: [s.teamA],
    });
    await t.withIdentity(s.alice.identity).mutation(api.invitations.acceptInvitation, { token });
    const rows = await memberByEmail(t, "alice@example.com");
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.status === "removed")).toHaveLength(1);
    const fresh = rows.find((r) => r.status === "active")!;
    expect(fresh.id).not.toBe(s.alice.memberId);
    expect(fresh.accessVersion).toBe(1);
    // The new row works through the guard.
    const teams = await t.withIdentity(s.alice.identity).query(api.teams.listTeams, w);
    expect(teams.find((team) => team.teamId === s.teamA)!.isMember).toBe(true);
  });

  it("writes no operations, refuses strangers and binds to the email under any sign-in", async () => {
    const { t, s, olivia, alice, w } = await setup2();
    // Creating and revoking an invitation writes no operation: the table is never synced.
    const before = await opCount(t);
    const inv = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "quiet@example.com",
      role: "member",
      teamIds: [s.teamA],
    });
    await olivia.mutation(api.invitations.revokeInvitation, {
      ...w,
      invitationId: inv.invitationId,
    });
    expect(await opCount(t)).toBe(before);

    // A plain member cannot revoke; an anonymous or unverified caller cannot accept.
    const second = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "quiet@example.com",
      role: "member",
      teamIds: [],
    });
    await expect(
      alice.mutation(api.invitations.revokeInvitation, { ...w, invitationId: second.invitationId }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      t.mutation(api.invitations.acceptInvitation, { token: second.token }),
    ).rejects.toMatchObject(code("UNAUTHENTICATED"));
    await expect(
      t
        .withIdentity({ ...identityFor("quiet@example.com"), emailVerified: false })
        .mutation(api.invitations.acceptInvitation, { token: second.token }),
    ).rejects.toMatchObject(code("UNAUTHENTICATED"));

    // A team of another workspace is NOT_FOUND.
    const other = t.withIdentity(identityFor("zed@example.com"));
    await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Z", key: "ZZ" },
    });
    const foreignTeam = await t.run(async (ctx) =>
      (await ctx.db.query("teams").collect()).find((team) => team.key === "ZZ")!,
    );
    await expect(
      olivia.mutation(api.invitations.createInvitation, {
        ...w,
        email: "late@example.com",
        role: "member",
        teamIds: [foreignTeam.id],
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));

    // The invited email under another sign-in does not slip past a suspended or active row.
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.alice.memberId });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect()).find(
        (invitation) => invitation.id === second.invitationId,
      )!;
      await ctx.db.patch(row._id, { email: "alice@example.com" });
    });
    await expect(
      t
        .withIdentity({
          ...identityFor("alice@example.com"),
          tokenIdentifier: "test|another-sign-in",
          subject: "test|another-sign-in",
        })
        .mutation(api.invitations.acceptInvitation, { token: second.token }),
    ).rejects.toMatchObject(code("MEMBER_REVOKED"));
    expect(await memberByEmail(t, "alice@example.com")).toHaveLength(1);
  });
});

describe("invitation abuse limits", () => {
  const create = (x: Awaited<ReturnType<typeof setup>>, email: string) =>
    x.olivia.mutation(api.invitations.createInvitation, {
      ...x.w,
      email,
      role: "member",
      teamIds: [],
    });

  it("rate limits a rapid loop of invitations per workspace and leaves no row for the refused call", async () => {
    const x = await setup();
    // The bucket holds a burst of 20.
    for (let i = 0; i < 20; i += 1) await create(x, `burst${i}@example.com`);
    await expect(create(x, "burst20@example.com")).rejects.toMatchObject({
      data: { code: "RATE_LIMITED", retryAfterMs: expect.any(Number) },
    });
    const rows = await invitationRows(x.t);
    expect(rows).toHaveLength(20);
    expect(rows.some((row) => row.email === "burst20@example.com")).toBe(false);
  });

  it("does not spend a token on a call refused by validation", async () => {
    const x = await setup();
    for (let i = 0; i < 30; i += 1) {
      await expect(create(x, "not-an-email")).rejects.toMatchObject(code("VALIDATION"));
    }
    await create(x, "ana@example.com");
  });

  it("caps the pending invitations of a workspace", async () => {
    const x = await setup();
    const now = Date.now();
    await x.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PENDING_INVITATIONS; i += 1) {
        await ctx.db.insert("invitations", {
          id: `seed-${i}`,
          workspaceId: x.s.workspaceId,
          email: `seed${i}@example.com`,
          role: "member",
          teamIds: [],
          tokenHash: `hash-${i}`,
          invitedBy: x.s.olivia.memberId,
          expiresAt: now + DAY,
          createdAt: now,
        });
      }
    });
    await expect(create(x, "over@example.com")).rejects.toMatchObject(code("CONFLICT"));
    // Re-inviting an email that is already pending replaces its row, so it still fits.
    await create(x, "seed0@example.com");
    // An expired or revoked row does not count.
    await x.t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect()).find((r) => r.id === "seed-1")!;
      await ctx.db.patch(row._id, { expiresAt: now - 1 });
    });
    await create(x, "over@example.com");
    await expect(create(x, "over2@example.com")).rejects.toMatchObject(code("CONFLICT"));
  });
});

describe("invitation mail limits across workspaces", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  async function twoWorkspaces() {
    const x = await setup();
    const second = await x.olivia.mutation(api.workspaces.createWorkspace, {
      name: "Second",
      slug: "second",
      issuePrefix: "SEC",
      timezone: "UTC",
      displayName: "Olivia",
      firstTeam: { name: "Core", key: "COR" },
    });
    const invite = (workspaceId: string, email: string) =>
      x.olivia.mutation(api.invitations.createInvitation, {
        workspaceId,
        email,
        role: "member",
        teamIds: [],
      });
    return { ...x, first: x.s.workspaceId, second: second.workspaceId, invite };
  }

  const mailedTo = async (t: TestConvex) =>
    (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).map(
      (job) => (job.args[0] as { recipientEmail: string }).recipientEmail,
    );

  function sendsMail() {
    vi.useFakeTimers();
    vi.stubEnv("EMAIL_PROVIDER", "cloudflare");
  }

  it("caps the invitations of one user across their workspaces", async () => {
    sendsMail();
    const x = await twoWorkspaces();
    for (let i = 0; i < 20; i += 1) await x.invite(x.first, `a${i}@example.com`);
    for (let i = 0; i < 10; i += 1) await x.invite(x.second, `b${i}@example.com`);
    await expect(x.invite(x.second, "b10@example.com")).rejects.toMatchObject({
      data: { code: "RATE_LIMITED", retryAfterMs: expect.any(Number) },
    });
    const rows = await invitationRows(x.t);
    expect(rows).toHaveLength(30);
    expect(rows.some((row) => row.email === "b10@example.com")).toBe(false);
  });

  it("does not limit a user across workspaces where the deployment sends no mail", async () => {
    const x = await twoWorkspaces();
    for (let i = 0; i < 20; i += 1) await x.invite(x.first, `a${i}@example.com`);
    for (let i = 0; i < 11; i += 1) await x.invite(x.second, `b${i}@example.com`);
    vi.stubEnv("EMAIL_PROVIDER", "none");
    await x.invite(x.second, "c@example.com");
    expect(await invitationRows(x.t)).toHaveLength(32);
  });

  it("stops mailing one address after three invitations, without refusing any", async () => {
    sendsMail();
    const x = await twoWorkspaces();
    await x.invite(x.first, "ana@example.com");
    await x.invite(x.second, " Ana@Example.com ");
    await x.invite(x.first, "ANA@example.com");
    const fourth = await x.invite(x.second, "ana@example.com");

    expect(fourth.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = (await invitationRows(x.t)).find((r) => r.id === fourth.invitationId);
    expect(row).toMatchObject({ email: "ana@example.com", workspaceId: x.second });
    expect(row?.revokedAt).toBeUndefined();
    expect(await mailedTo(x.t)).toEqual(Array(3).fill("ana@example.com"));

    await x.invite(x.second, "bo@example.com");
    expect(await mailedTo(x.t)).toContain("bo@example.com");
    const buckets = await x.t.run((ctx) => ctx.db.query("rateLimits").collect());
    const recipients = buckets.filter((bucket) => bucket.name === "invitationMailsByRecipient");
    expect(recipients.map((bucket) => bucket.key).sort()).toEqual(
      [await hashToken("ana@example.com"), await hashToken("bo@example.com")].sort(),
    );
  });

  it("still schedules the mail of an ordinary invitation", async () => {
    sendsMail();
    const x = await twoWorkspaces();
    await x.invite(x.first, "ana@example.com");
    expect(await mailedTo(x.t)).toEqual(["ana@example.com"]);
  });
});
