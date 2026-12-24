import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { buildGuardedCtx } from "../convex/lib/guard";
import {
  identityFor,
  insertMember,
  newTest,
  seedWorkspace,
  testId,
  type TestConvex,
} from "./helpers";

const OWEN = identityFor("owen@example.com");
const OWEN_ID = testId(90);

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const carol = t.withIdentity(s.carol.identity);
  const owenRow = await insertMember(t, {
    id: OWEN_ID,
    workspaceId: s.workspaceId,
    userId: OWEN.tokenIdentifier,
    email: OWEN.email,
    role: "owner",
    displayName: "Owen",
  });
  const owen = t.withIdentity(OWEN);
  return { t, s, w, olivia, carol, owen, owenId: owenRow.id };
}

const invitationRow = (t: TestConvex, id: string) =>
  t.run(async (ctx) =>
    ctx.db
      .query("invitations")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );

describe("invitation revocation on member access changes", () => {
  it("removing a member revokes all their pending invitations while keeping accepted and other admins' invitations", async () => {
    const { t, s, w, olivia, carol } = await setup();

    const carolPending = await carol.mutation(api.invitations.createInvitation, {
      ...w,
      email: "pending-by-carol@example.com",
      role: "member",
      teamIds: [s.teamA],
    });
    const carolAccepted = await carol.mutation(api.invitations.createInvitation, {
      ...w,
      email: "accepted-by-carol@example.com",
      role: "member",
      teamIds: [],
    });
    await t
      .withIdentity(identityFor("accepted-by-carol@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: carolAccepted.token });

    const oliviaPending = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "pending-by-olivia@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.carol.memberId });

    // Carol's pending invitation is revoked and cannot be previewed or accepted.
    expect((await invitationRow(t, carolPending.invitationId))?.revokedAt).toBeTypeOf("number");
    expect(
      await t.query(api.invitations.previewInvitation, { token: carolPending.token }),
    ).toBeNull();
    await expect(
      t
        .withIdentity(identityFor("pending-by-carol@example.com"))
        .mutation(api.invitations.acceptInvitation, { token: carolPending.token }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });

    // Carol's accepted invitation is untouched and the joined member stays active.
    const acceptedRow = await invitationRow(t, carolAccepted.invitationId);
    expect(acceptedRow?.acceptedAt).toBeTypeOf("number");
    expect(acceptedRow?.revokedAt).toBeUndefined();

    // Olivia's pending invitation stays valid.
    expect((await invitationRow(t, oliviaPending.invitationId))?.revokedAt).toBeUndefined();
    expect(
      await t.query(api.invitations.previewInvitation, { token: oliviaPending.token }),
    ).not.toBeNull();
  });

  it("suspending a member revokes all their pending invitations and restoring does not bring them back", async () => {
    const { t, s, w, olivia, carol } = await setup();

    const inv = await carol.mutation(api.invitations.createInvitation, {
      ...w,
      email: "carol-invite@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.carol.memberId });
    const revokedAt = (await invitationRow(t, inv.invitationId))?.revokedAt;
    expect(revokedAt).toBeTypeOf("number");

    await olivia.mutation(api.members.reactivateMember, { ...w, memberId: s.carol.memberId });
    expect((await invitationRow(t, inv.invitationId))?.revokedAt).toBe(revokedAt);
    await expect(
      t
        .withIdentity(identityFor("carol-invite@example.com"))
        .mutation(api.invitations.acceptInvitation, { token: inv.token }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });

  it("suspending an owner stays one step and revokes all their pending invitations", async () => {
    const { t, w, olivia, owen, owenId } = await setup();

    const adminInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-admin@example.com",
      role: "admin",
      teamIds: [],
    });
    const memberInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-member@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.suspendMember, { ...w, memberId: owenId });

    expect((await invitationRow(t, adminInv.invitationId))?.revokedAt).toBeTypeOf("number");
    expect((await invitationRow(t, memberInv.invitationId))?.revokedAt).toBeTypeOf("number");
  });

  it("changing role to member revokes all pending invitations and promoting back does not restore them", async () => {
    const { t, s, w, olivia, carol, owen, owenId } = await setup();

    const carolInv = await carol.mutation(api.invitations.createInvitation, {
      ...w,
      email: "carol-to-member@example.com",
      role: "member",
      teamIds: [],
    });
    const owenAdminInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-admin-to-member@example.com",
      role: "admin",
      teamIds: [],
    });
    const owenMemberInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-member-to-member@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: s.carol.memberId,
      role: "member",
    });
    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: owenId,
      role: "member",
    });

    expect((await invitationRow(t, carolInv.invitationId))?.revokedAt).toBeTypeOf("number");
    expect((await invitationRow(t, owenAdminInv.invitationId))?.revokedAt).toBeTypeOf("number");
    expect((await invitationRow(t, owenMemberInv.invitationId))?.revokedAt).toBeTypeOf("number");

    // Promoting back up does not restore revoked invitations.
    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: s.carol.memberId,
      role: "admin",
    });
    expect((await invitationRow(t, carolInv.invitationId))?.revokedAt).toBeTypeOf("number");
  });

  it("demoting owner to admin revokes only admin-role invitations and keeps member-role ones live", async () => {
    const { t, w, olivia, owen, owenId } = await setup();

    const adminInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "new-admin@example.com",
      role: "admin",
      teamIds: [],
    });
    const memberInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "new-member@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: owenId,
      role: "admin",
    });

    expect((await invitationRow(t, adminInv.invitationId))?.revokedAt).toBeTypeOf("number");
    expect((await invitationRow(t, memberInv.invitationId))?.revokedAt).toBeUndefined();

    // Revoked admin invitation fails; member invitation still works.
    await expect(
      t
        .withIdentity(identityFor("new-admin@example.com"))
        .mutation(api.invitations.acceptInvitation, { token: adminInv.token }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await t
      .withIdentity(identityFor("new-member@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: memberInv.token });
    expect((await invitationRow(t, memberInv.invitationId))?.acceptedAt).toBeTypeOf("number");

    // Promoting back to owner does not restore the revoked admin invitation.
    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: owenId,
      role: "owner",
    });
    expect((await invitationRow(t, adminInv.invitationId))?.revokedAt).toBeTypeOf("number");
  });

  it("promoting an admin to owner keeps their pending invitations live", async () => {
    const { t, s, w, olivia, carol } = await setup();

    const inv = await carol.mutation(api.invitations.createInvitation, {
      ...w,
      email: "carol-promote@example.com",
      role: "member",
      teamIds: [],
    });

    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: s.carol.memberId,
      role: "owner",
    });

    expect((await invitationRow(t, inv.invitationId))?.revokedAt).toBeUndefined();
  });

  it("refuses direct owner removal with CONFLICT demoteFirst and revokes nothing when refused", async () => {
    const { t, s, w, olivia, carol, owen, owenId } = await setup();

    const owenAdminInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-a@example.com",
      role: "admin",
      teamIds: [],
    });
    const owenMemberInv = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "owen-m@example.com",
      role: "member",
      teamIds: [],
    });

    // Admin trying to remove an owner gets FORBIDDEN first, revoking nothing.
    await expect(
      carol.mutation(api.members.removeMember, { ...w, memberId: owenId }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect((await invitationRow(t, owenAdminInv.invitationId))?.revokedAt).toBeUndefined();

    // Owner trying to remove another active owner gets CONFLICT with reason "demoteFirst", revoking nothing.
    await expect(
      olivia.mutation(api.members.removeMember, { ...w, memberId: owenId }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "demoteFirst" } });
    expect((await invitationRow(t, owenAdminInv.invitationId))?.revokedAt).toBeUndefined();
    expect((await invitationRow(t, owenMemberInv.invitationId))?.revokedAt).toBeUndefined();

    // Demoting to admin revokes only admin invitations; then removing succeeds and revokes the rest.
    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: owenId,
      role: "admin",
    });
    expect((await invitationRow(t, owenAdminInv.invitationId))?.revokedAt).toBeTypeOf("number");
    expect((await invitationRow(t, owenMemberInv.invitationId))?.revokedAt).toBeUndefined();

    await olivia.mutation(api.members.removeMember, { ...w, memberId: owenId });
    expect((await invitationRow(t, owenMemberInv.invitationId))?.revokedAt).toBeTypeOf("number");

    // Now Olivia is the last active owner: removing self throws LAST_OWNER (before demoteFirst) and revokes nothing.
    const oliviaInv = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "olivia-inv@example.com",
      role: "member",
      teamIds: [],
    });
    await expect(
      olivia.mutation(api.members.removeMember, { ...w, memberId: s.olivia.memberId }),
    ).rejects.toMatchObject({ data: { code: "LAST_OWNER" } });
    expect((await invitationRow(t, oliviaInv.invitationId))?.revokedAt).toBeUndefined();
  });

  it("revokeInvitationsOfMember returns how many invitations it revoked and skips already revoked ones", async () => {
    const { t, s, w, owen, owenId } = await setup();

    const first = await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "one@example.com",
      role: "admin",
      teamIds: [],
    });
    await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "two@example.com",
      role: "admin",
      teamIds: [],
    });
    await owen.mutation(api.invitations.createInvitation, {
      ...w,
      email: "three@example.com",
      role: "member",
      teamIds: [],
    });
    await owen.mutation(api.invitations.revokeInvitation, {
      ...w,
      invitationId: first.invitationId,
    });

    const countAdmin = await t.run(async (ctx) => {
      const identity = {
        tokenIdentifier: s.olivia.identity.tokenIdentifier,
        email: s.olivia.identity.email,
        name: null,
      };
      const { sys } = await buildGuardedCtx(ctx, identity, s.workspaceId);
      return await sys.revokeInvitationsOfMember(owenId, { role: "admin" });
    });
    expect(countAdmin).toBe(1);

    const countRemaining = await t.run(async (ctx) => {
      const identity = {
        tokenIdentifier: s.olivia.identity.tokenIdentifier,
        email: s.olivia.identity.email,
        name: null,
      };
      const { sys } = await buildGuardedCtx(ctx, identity, s.workspaceId);
      return await sys.revokeInvitationsOfMember(owenId);
    });
    expect(countRemaining).toBe(1);
  });
});
