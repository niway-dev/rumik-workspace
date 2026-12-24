import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import {
  identityFor,
  insertMember,
  insertTeamMember,
  newTest,
  testId,
  type TestConvex,
} from "./helpers";

const OLIVIA = identityFor("olivia@example.com");
const OWEN = identityFor("owen@example.com");
const CARL = identityFor("carl@example.com");

const OWEN_ID = testId(10);
const CARL_ID = testId(11);

/** Olivia creates the workspace (owner); extra members are raw rows with every root field set. */
async function setup() {
  const t = newTest();
  const { workspaceId } = await t.withIdentity(OLIVIA).mutation(api.workspaces.createWorkspace, {
    name: "Rumik Studio",
    slug: "rumik",
    issuePrefix: "RMK",
    timezone: "UTC",
    displayName: "Olivia",
    firstTeam: { name: "Team A", key: "TMA" },
  });
  const oliviaId = await t.run(async (ctx) => (await ctx.db.query("members").first())!.id);
  const add = (
    id: string,
    identity: typeof OWEN,
    role: "owner" | "admin" | "member",
    name: string,
  ) =>
    insertMember(t, {
      id,
      workspaceId,
      userId: identity.tokenIdentifier,
      email: identity.email,
      role,
      displayName: name,
    });
  return { t, workspaceId, oliviaId, add };
}

const as = (t: TestConvex, identity: typeof OLIVIA) => t.withIdentity(identity);

const memberRow = (t: TestConvex, id: string) =>
  t.run(async (ctx) =>
    ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );

const operationCount = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);

describe("lastOwner", () => {
  it("lastOwner protects the last active owner", async () => {
    const { t, workspaceId, oliviaId, add } = await setup();
    const olivia = as(t, OLIVIA);
    const args = { workspaceId, memberId: oliviaId };

    // The last owner cannot be demoted, suspended or removed.
    await expect(
      olivia.mutation(api.members.updateMemberRole, { ...args, role: "admin" }),
    ).rejects.toMatchObject({ data: { code: "LAST_OWNER" } });
    await expect(olivia.mutation(api.members.suspendMember, args)).rejects.toMatchObject({
      data: { code: "LAST_OWNER" },
    });
    await expect(olivia.mutation(api.members.removeMember, args)).rejects.toMatchObject({
      data: { code: "LAST_OWNER" },
    });
    expect((await memberRow(t, oliviaId))?.role).toBe("owner");
    expect((await memberRow(t, oliviaId))?.accessVersion).toBe(1);

    // Owner demotes self while another active owner exists: allowed.
    await add(OWEN_ID, OWEN, "owner", "Owen");
    await olivia.mutation(api.members.updateMemberRole, { ...args, role: "admin" });
    expect(await memberRow(t, oliviaId)).toMatchObject({ role: "admin", accessVersion: 2 });

    // Second owner suspended, then the only active owner demotes self: LAST_OWNER.
    await as(t, OWEN).mutation(api.members.updateMemberRole, {
      workspaceId,
      memberId: oliviaId,
      role: "owner",
    });
    await olivia.mutation(api.members.suspendMember, { workspaceId, memberId: OWEN_ID });
    expect((await memberRow(t, OWEN_ID))?.status).toBe("suspended");
    await expect(
      olivia.mutation(api.members.updateMemberRole, { ...args, role: "member" }),
    ).rejects.toMatchObject({ data: { code: "LAST_OWNER" } });

    // Admin suspends an owner: FORBIDDEN (even a suspended owner, and before LAST_OWNER).
    await add(CARL_ID, CARL, "admin", "Carl");
    await expect(
      as(t, CARL).mutation(api.members.suspendMember, { workspaceId, memberId: oliviaId }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      as(t, CARL).mutation(api.members.removeMember, { workspaceId, memberId: OWEN_ID }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      as(t, CARL).mutation(api.members.updateMemberRole, {
        workspaceId,
        memberId: CARL_ID,
        role: "member",
      }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

    // updateMemberRole to the current role is a no-op: no write, no operation, no version raise.
    const before = await operationCount(t);
    const versionBefore = (await memberRow(t, oliviaId))?.accessVersion;
    await olivia.mutation(api.members.updateMemberRole, { ...args, role: "owner" });
    expect(await operationCount(t)).toBe(before);
    expect((await memberRow(t, oliviaId))?.accessVersion).toBe(versionBefore);

    // Suspending a suspended member and reactivating an active one are no-ops too.
    await olivia.mutation(api.members.suspendMember, { workspaceId, memberId: OWEN_ID });
    await olivia.mutation(api.members.reactivateMember, { workspaceId, memberId: oliviaId });
    expect(await operationCount(t)).toBe(before);

    // A suspended owner still cannot be removed directly: demote first, then remove.
    await expect(
      olivia.mutation(api.members.removeMember, { workspaceId, memberId: OWEN_ID }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "demoteFirst" } });
    await olivia.mutation(api.members.updateMemberRole, {
      workspaceId,
      memberId: OWEN_ID,
      role: "admin",
    });

    // A removed member: reactivate, suspend, role change and remove are NOT_FOUND.
    await olivia.mutation(api.members.removeMember, { workspaceId, memberId: OWEN_ID });
    expect((await memberRow(t, OWEN_ID))?.status).toBe("removed");
    for (const call of [
      olivia.mutation(api.members.reactivateMember, { workspaceId, memberId: OWEN_ID }),
      olivia.mutation(api.members.suspendMember, { workspaceId, memberId: OWEN_ID }),
      olivia.mutation(api.members.removeMember, { workspaceId, memberId: OWEN_ID }),
      olivia.mutation(api.members.updateMemberRole, {
        workspaceId,
        memberId: OWEN_ID,
        role: "member",
      }),
    ]) {
      await expect(call).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    }
  });

  it("member changes write one operation each, archive team rows and hide emails", async () => {
    const { t, workspaceId, add } = await setup();
    await add(CARL_ID, CARL, "member", "Carl");
    const teamId = await t.run(async (ctx) => (await ctx.db.query("teams").first())!.id);
    await insertTeamMember(t, {
      id: testId(20),
      workspaceId,
      teamId,
      memberId: CARL_ID,
      scopeKey: `team:${teamId}`,
    });
    const olivia = as(t, OLIVIA);

    const members = await olivia.query(api.members.listMembers, { workspaceId });
    expect(members.map((m) => m.email)).toEqual(["carl@example.com", "olivia@example.com"]);
    const asCarl = await as(t, CARL).query(api.members.listMembers, { workspaceId });
    expect(asCarl.map((m) => m.email)).toEqual([null, null]);

    const seqBefore = await operationCount(t);
    await olivia.mutation(api.members.removeMember, { workspaceId, memberId: CARL_ID });
    const ops = (await t.run(async (ctx) => ctx.db.query("operations").collect())).slice(seqBefore);
    expect(ops.map((o) => [o.rootKind, o.kind])).toEqual([
      ["member", "update"],
      ["teamMember", "archive"],
    ]);
    expect(ops[0]).toMatchObject({ rootRev: 2, patch: { status: "removed", accessVersion: 2 } });
    expect(Object.keys(ops[0]!.patch as object)).not.toContain("email");
    const row = await t.run(async (ctx) =>
      ctx.db
        .query("teamMembers")
        .withIndex("by_logical_id", (q) => q.eq("id", testId(20)))
        .first(),
    );
    expect(row?.archivedAt).toBeTypeOf("number");
    expect(await olivia.query(api.members.listMembers, { workspaceId })).toHaveLength(1);
  });
});
