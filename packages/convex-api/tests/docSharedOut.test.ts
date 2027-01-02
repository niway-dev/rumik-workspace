import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { MAX_SHARED_OUT_GRANTS } from "../convex/model/docGrants";
import { code, feedSetup } from "./feed";
import { identityFor } from "./helpers";

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const alice = as(s.alice);
  const carol = as(s.carol);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const doc = async (scopeKey: string, title: string) => {
    const docId = newLogicalId();
    await alice.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    return docId;
  };
  const grant = (docId: string, granteeTeamId: string, role: "view" | "edit" = "view") =>
    alice.mutation(api.docGrants.grantToTeam, {
      ...op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role,
    });
  const sharedOut = (who: typeof alice, teamId: string = s.teamA) =>
    who.query(api.docGrants.listSharedOut, { ...w, teamId });
  const onlyTeamB = async () => {
    const identity = identityFor("dan@example.com");
    const memberId = newLogicalId();
    await x.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("members", {
        id: memberId,
        workspaceId: s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        userId: identity.tokenIdentifier,
        email: identity.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Dan",
      });
    });
    await x.olivia.mutation(api.teams.addTeamMember, { ...w, teamId: s.teamB, memberId });
    return x.t.withIdentity(identity);
  };
  const scopeA = `team:${s.teamA}` as const;
  return { ...x, alice, carol, op, doc, grant, sharedOut, onlyTeamB, scopeA };
}

describe("docGrants:listSharedOut", () => {
  it("answers in one call what the per-doc query answers for each doc of the team", async () => {
    const x = await setup();
    const lent = await x.doc(x.scopeA, "Lent");
    const revoked = await x.doc(x.scopeA, "Revoked");
    const kept = await x.doc(x.scopeA, "Kept");
    await x.grant(lent, x.s.teamB, "edit");
    await x.grant(revoked, x.s.teamB);
    await x.alice.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: revoked,
      granteeTeamId: x.s.teamB,
    });

    const perDoc = (
      await Promise.all(
        [lent, revoked, kept].map((docId) =>
          x.alice.query(api.docGrants.listDocGrants, { ...x.w, docId }),
        ),
      )
    ).flat();
    expect(await x.sharedOut(x.alice)).toEqual(
      perDoc.map(({ docId, granteeTeamId, role }) => ({ docId, granteeTeamId, role })),
    );
    expect(await x.sharedOut(x.alice)).toEqual([
      { docId: lent, granteeTeamId: x.s.teamB, role: "edit" },
    ]);
  });

  it("answers an admin outside the team, as the per-doc query does", async () => {
    const x = await setup();
    const id = await x.doc(x.scopeA, "Lent");
    await x.grant(id, x.s.teamB);
    expect(await x.carol.query(api.docGrants.listDocGrants, { ...x.w, docId: id })).toHaveLength(1);
    expect(await x.sharedOut(x.carol)).toEqual([
      { docId: id, granteeTeamId: x.s.teamB, role: "view" },
    ]);
  });

  it("refuses a caller who is not a member of the workspace", async () => {
    const x = await setup();
    const id = await x.doc(x.scopeA, "Lent");
    await x.grant(id, x.s.teamB);
    const stranger = x.t.withIdentity(identityFor("mallory@example.com"));
    await expect(
      stranger.query(api.docGrants.listDocGrants, { ...x.w, docId: id }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(x.sharedOut(stranger)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      x.t.query(api.docGrants.listSharedOut, { ...x.w, teamId: x.s.teamA }),
    ).rejects.toThrow();
  });

  it("refuses a member of another workspace, with either workspace id", async () => {
    const x = await setup();
    const id = await x.doc(x.scopeA, "Lent");
    await x.grant(id, x.s.teamB);
    const identity = identityFor("eve@example.com");
    const eve = x.t.withIdentity(identity);
    const other = await eve.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Eve",
      firstTeam: { name: "Elsewhere", key: "ELS" },
    });
    await expect(x.sharedOut(eve)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      eve.query(api.docGrants.listSharedOut, {
        workspaceId: other.workspaceId,
        teamId: x.s.teamA,
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("refuses a member of another team only, even the team the doc is lent to", async () => {
    const x = await setup();
    const id = await x.doc(x.scopeA, "Lent");
    await x.grant(id, x.s.teamB);
    const dan = await x.onlyTeamB();
    expect(await dan.query(api.docGrants.listDocGrants, { ...x.w, docId: id })).toHaveLength(1);
    await expect(x.sharedOut(dan)).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await x.sharedOut(dan, x.s.teamB)).toEqual([]);
  });

  it("leaves out an archived doc and a doc that left the team, even with a live grant row", async () => {
    const x = await setup();
    const archived = await x.doc(x.scopeA, "Archived");
    const drafted = await x.doc(x.scopeA, "Now private");
    const moved = await x.doc(x.scopeA, "Now in the workspace");
    for (const id of [archived, drafted, moved]) await x.grant(id, x.s.teamB);
    await x.t.run(async (ctx) => {
      const changes = new Map<string, { archivedAt?: number; scopeKey?: string }>([
        [archived, { archivedAt: Date.now() }],
        [drafted, { scopeKey: `user:${x.s.alice.memberId}` }],
        [moved, { scopeKey: "ws" }],
      ]);
      for (const row of await ctx.db.query("docs").collect()) {
        const change = changes.get(row.id);
        if (change !== undefined) await ctx.db.patch(row._id, change);
      }
    });
    expect(await x.sharedOut(x.alice)).toEqual([]);
  });

  it(`reads at most ${MAX_SHARED_OUT_GRANTS} grant rows`, async () => {
    const x = await setup();
    const id = await x.doc(x.scopeA, "Lent");
    await x.grant(id, x.s.teamB);
    await x.t.run(async (ctx) => {
      const [grant] = await ctx.db.query("docGrants").collect();
      const { _id, _creationTime, ...row } = grant!;
      for (let i = 0; i < MAX_SHARED_OUT_GRANTS; i += 1) {
        await ctx.db.insert("docGrants", { ...row, id: newLogicalId() });
      }
    });
    expect(await x.sharedOut(x.alice)).toHaveLength(MAX_SHARED_OUT_GRANTS);
  });

  it("answers NOT_FOUND for a team that does not exist", async () => {
    const x = await setup();
    await expect(x.sharedOut(x.alice, newLogicalId())).rejects.toMatchObject(code("NOT_FOUND"));
  });
});
