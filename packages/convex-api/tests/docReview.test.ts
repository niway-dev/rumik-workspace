import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { listDocFolders, updateDocFolder, archiveDocFolder } from "../convex/model/docFolders";
import { listDocs } from "../convex/model/docs";
import { seedAgent, runAsAgent } from "./agentHelpers";
import { code, feedSetup } from "./feed";

const body = (text: string, extra: unknown[] = []) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...extra] }],
});

/** Findings of the layer 7.1 verifier review, each with the regression it needs. */
async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const doc = async (who: typeof olivia, scopeKey: string, title = "A doc") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    return docId;
  };
  const folder = async (who: typeof olivia, scopeKey: string, name: string) => {
    const folderId = newLogicalId();
    await who.mutation(api.docFolders.createDocFolder, { ...op(), folderId, scopeKey, name });
    return folderId;
  };
  const grant = (who: typeof olivia, docId: string, granteeTeamId: string, role = "view") =>
    who.mutation(api.docGrants.grantToTeam, {
      ...op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role: role as "view" | "edit",
    });
  const revoke = (who: typeof olivia, docId: string, granteeTeamId: string) =>
    who.mutation(api.docGrants.revokeDocGrant, { ...w, docId, granteeTeamId });
  // A member of team B alone (alice is in A alone).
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
      userId: "test|dan@example.com",
      email: "dan@example.com",
      role: "member",
      status: "active",
      accessVersion: 1,
      displayName: "Dan",
    });
  });
  await olivia.mutation(api.teams.addTeamMember, { ...w, teamId: s.teamB, memberId });
  const dan = x.t.withIdentity({
    tokenIdentifier: "test|dan@example.com",
    subject: "test|dan@example.com",
    issuer: "test",
    email: "dan@example.com",
    emailVerified: true,
    name: "dan",
  });
  return { ...x, olivia, alice, dan, op, doc, folder, grant, revoke, scopeA, scopeB };
}

describe("logical ids cannot collide across scopes", () => {
  it("refuses the docId, folderId and grantId of a row the caller cannot read", async () => {
    const x = await setup();
    const docB = await x.doc(x.dan, x.scopeB, "B only");
    const folderB = await x.folder(x.dan, x.scopeB, "B folder");
    await expect(
      x.alice.mutation(api.docs.createDoc, {
        ...x.op(),
        docId: docB,
        scopeKey: x.scopeA,
        title: "dup",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(
      x.alice.mutation(api.docFolders.createDocFolder, {
        ...x.op(),
        folderId: folderB,
        scopeKey: x.scopeA,
        name: "dup",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));

    const docA = await x.doc(x.alice, x.scopeA, "A doc");
    await x.grant(x.alice, docA, x.s.teamB);
    const [existing] = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    const other = await x.doc(x.alice, x.scopeA, "Another");
    await expect(
      x.alice.mutation(api.docGrants.grantToTeam, {
        ...x.op(),
        grantId: existing!.id,
        docId: other,
        granteeTeamId: x.s.teamB,
        role: "view",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    // The real doc is untouched: it is still the only B doc and still readable by B.
    expect((await x.dan.query(api.docs.getDoc, { ...x.w, docId: docB }))?.title).toBe("B only");
  });
});

describe("moveDoc replay", () => {
  it("replays a cross-scope move by operationId and refuses the id for another doc", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    const operationId = newLogicalId();
    const input = { ...x.w, operationId, docId: id, toScopeKey: "ws" };
    const first = await x.alice.mutation(api.docs.moveDoc, input);
    const again = await x.alice.mutation(api.docs.moveDoc, input);
    expect(again).toEqual(first);
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: id }))?.rev).toBe(first.rev);

    const second = await x.doc(x.alice, x.scopeA, "Second");
    await expect(
      x.alice.mutation(api.docs.moveDoc, { ...input, docId: second }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });
});

describe("grant revive and the grantee feed", () => {
  it("a revoked grant is hidden from the grantee's bootstrap and revives with its row", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Shared");
    await x.grant(x.alice, id, x.s.teamB);
    const live = await x.bootstrapAll(x.dan, x.scopeB);
    expect(live.rows.filter((r) => r.table === "docGrants")).toHaveLength(1);

    await x.revoke(x.alice, id, x.s.teamB);
    const gone = await x.bootstrapAll(x.dan, x.scopeB);
    expect(gone.rows.filter((r) => r.table === "docGrants")).toHaveLength(0);

    // Re-granting after a move out of the source revives the same row, with a fresh snapshot.
    await x.alice.mutation(api.docs.moveDoc, { ...x.op(), docId: id, toScopeKey: "ws" });
    await x.alice.mutation(api.docs.moveDoc, { ...x.op(), docId: id, toScopeKey: x.scopeA });
    await x.grant(x.alice, id, x.s.teamB, "edit");
    const rows = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "edit", docTitle: "Shared", sourceScopeKey: x.scopeA });
    expect(rows[0]?.archivedAt).toBeUndefined();
    const revived = await x.bootstrapAll(x.dan, x.scopeB);
    expect(revived.rows.filter((r) => r.table === "docGrants")).toHaveLength(1);
  });

  it("refuses to replay an operationId of another grantee or another doc", async () => {
    const x = await setup();
    const one = await x.doc(x.alice, x.scopeA, "One");
    const two = await x.doc(x.alice, x.scopeA, "Two");
    const operationId = newLogicalId();
    await x.alice.mutation(api.docGrants.grantToTeam, {
      ...x.w,
      operationId,
      grantId: newLogicalId(),
      docId: one,
      granteeTeamId: x.s.teamB,
      role: "view",
    });
    await expect(
      x.alice.mutation(api.docGrants.grantToTeam, {
        ...x.w,
        operationId,
        grantId: newLogicalId(),
        docId: two,
        granteeTeamId: x.s.teamB,
        role: "view",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });

  it("a grantee reads the body through the grant and loses it on revoke", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Body");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: id,
      baseRev: 0,
      content: body("hello grantee"),
    });
    const args = { ...x.w, rootKind: "doc" as const, rootId: id };
    expect(await x.dan.query(api.bodies.getBody, args)).toBeNull();
    await x.grant(x.alice, id, x.s.teamB);
    expect(await x.dan.query(api.bodies.getBody, args)).toMatchObject({
      rev: 1,
      content: body("hello grantee"),
    });
    await expect(
      x.dan.mutation(api.bodies.saveBody, {
        ...x.op(),
        rootKind: "doc",
        rootId: id,
        baseRev: 1,
        content: body("nope"),
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await x.revoke(x.alice, id, x.s.teamB);
    expect(await x.dan.query(api.bodies.getBody, args)).toBeNull();
  });
});

describe("backlinks respect read access", () => {
  it("hides a source doc the caller cannot read", async () => {
    const x = await setup();
    const target = await x.doc(x.alice, x.scopeA, "Target");
    const targetKey = (await x.alice.query(api.docs.getDoc, { ...x.w, docId: target }))!.key;
    const hidden = await x.doc(x.dan, x.scopeB, "Hidden source");
    await x.dan.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: hidden,
      baseRev: 0,
      content: body("see ", [{ type: "wikiLink", attrs: { key: targetKey } }]),
    });
    const visible = await x.doc(x.alice, x.scopeA, "Visible source");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: visible,
      baseRev: 0,
      content: body("see ", [{ type: "wikiLink", attrs: { key: targetKey, label: "Alias" } }]),
    });
    const seenByAlice = await x.alice.query(api.docs.listBacklinks, { ...x.w, targetId: target });
    expect(seenByAlice.page.map((b) => b.docId)).toEqual([visible]);
    expect(seenByAlice.page[0]).toMatchObject({ label: "Alias" });
  });
});

describe("folders", () => {
  it("collides names that differ only by Unicode normalization", async () => {
    const x = await setup();
    await x.folder(x.alice, x.scopeA, "Café");
    await expect(
      x.alice.mutation(api.docFolders.createDocFolder, {
        ...x.op(),
        folderId: newLogicalId(),
        scopeKey: x.scopeA,
        name: "Café",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });
});

describe("agents and user: scopes", () => {
  async function seedPrivate(personalScope: boolean) {
    const x = await setup();
    const userScope = `user:${x.s.alice.memberId}`;
    const folderId = await x.folder(x.alice, userScope, "Private folder");
    const docId = await x.doc(x.alice, userScope, "Private doc");
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      personalScope,
    });
    return { ...x, userScope, folderId, docId, agent };
  }

  it("with personalScope off an agent sees and touches none of the delegator's drafts", async () => {
    const x = await seedPrivate(false);
    await runAsAgent(x.t, x.agent.keyHash, async ({ db, sys, access }) => {
      const ctx = { db, sys };
      expect(await listDocFolders(ctx, access, { scopeKey: x.userScope })).toEqual([]);
      expect(await listDocs(ctx, access, { scopeKey: x.userScope })).toEqual([]);
      await expect(
        updateDocFolder({ ...ctx, scheduler: undefined as never }, access, {
          operationId: newLogicalId(),
          folderId: x.folderId,
          name: "renamed",
        }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(
        archiveDocFolder({ ...ctx, scheduler: undefined as never }, access, {
          operationId: newLogicalId(),
          folderId: x.folderId,
        }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
    });
  });

  it("with personalScope on an agent reads the drafts but writes none it did not create", async () => {
    const x = await seedPrivate(true);
    await runAsAgent(x.t, x.agent.keyHash, async ({ db, sys, access }) => {
      const ctx = { db, sys };
      const folders = await listDocFolders(ctx, access, { scopeKey: x.userScope });
      expect(folders.map((f) => f.id)).toEqual([x.folderId]);
      const docs = await listDocs(ctx, access, { scopeKey: x.userScope });
      expect(docs.map((d) => [d.id, d.access])).toEqual([[x.docId, "view"]]);
      await expect(
        updateDocFolder({ ...ctx, scheduler: undefined as never }, access, {
          operationId: newLogicalId(),
          folderId: x.folderId,
          name: "renamed",
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
    });
  });
});
