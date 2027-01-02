import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

const body = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const bob = as(s.bob);
  const carol = as(s.carol);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const folder = async (who: typeof olivia, scopeKey: string, name: string, parent?: string) => {
    const folderId = newLogicalId();
    await who.mutation(api.docFolders.createDocFolder, {
      ...op(),
      folderId,
      scopeKey,
      name,
      ...(parent === undefined ? {} : { parentFolderId: parent }),
    });
    return folderId;
  };
  const doc = async (
    who: typeof olivia,
    scopeKey: string,
    title = "A doc",
    extra: Record<string, unknown> = {},
  ) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title, ...extra });
    return docId;
  };
  const save = (who: typeof olivia, docId: string, baseRev: number, text = "hello") =>
    who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content: body(text),
    });
  const get = (who: typeof olivia, docId: string) => who.query(api.docs.getDoc, { ...w, docId });
  const grant = (
    who: typeof olivia,
    docId: string,
    granteeTeamId: string,
    role: "view" | "edit" = "view",
  ) =>
    who.mutation(api.docGrants.grantToTeam, {
      ...op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role,
    });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  return { ...x, olivia, alice, bob, carol, op, folder, doc, save, get, grant, scopeA, scopeB };
}

describe("docs: scopes and reads (AC3)", () => {
  it("creates a doc with a DOC-N key, a slug and the creator as owner", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Hello World!");
    const view = await x.get(x.alice, id);
    expect(view).toMatchObject({
      key: "DOC-1",
      slug: "hello-world",
      status: "draft",
      access: "write",
      otEpoch: 0,
      ownerMemberId: x.s.alice.memberId,
    });
    const second = await x.doc(x.alice, x.scopeA, "Second");
    expect((await x.get(x.alice, second))?.key).toBe("DOC-2");
  });

  it("numbers are workspace-wide across scopes", async () => {
    const x = await setup();
    await x.doc(x.alice, x.scopeA);
    const ws = await x.doc(x.carol, "ws");
    expect((await x.get(x.carol, ws))?.key).toBe("DOC-2");
  });

  it("any active member writes and reads ws docs; team docs belong to the team", async () => {
    const x = await setup();
    const wsDoc = await x.doc(x.alice, "ws", "Handbook");
    expect((await x.get(x.carol, wsDoc))?.access).toBe("write");
    expect((await x.get(x.bob, wsDoc))?.title).toBe("Handbook");

    const teamDoc = await x.doc(x.alice, x.scopeA, "Team A doc");
    expect(await x.get(x.bob, teamDoc)).not.toBeNull();
    // An admin reads every team's docs without being a member (read-only).
    expect((await x.get(x.carol, teamDoc))?.access).toBe("view");
    await expect(
      x.carol.mutation(api.docs.updateDoc, { ...x.op(), docId: teamDoc, patch: { title: "x" } }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("a team doc is not readable by a member outside the team", async () => {
    const x = await setup();
    const docB = await x.doc(x.olivia, x.scopeB, "Team B only");
    expect(await x.get(x.alice, docB)).toBeNull();
    await expect(
      x.alice.mutation(api.docs.updateDoc, { ...x.op(), docId: docB, patch: { title: "x" } }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("a user: draft is read by its owner only", async () => {
    const x = await setup();
    const draft = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Private");
    expect(await x.get(x.alice, draft)).not.toBeNull();
    expect(await x.get(x.bob, draft)).toBeNull();
    expect(await x.get(x.olivia, draft)).toBeNull();
    await expect(
      x.bob.mutation(api.docs.createDoc, {
        ...x.op(),
        docId: newLogicalId(),
        scopeKey: `user:${x.s.alice.memberId}`,
        title: "x",
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("validates title, tags, icon and status", async () => {
    const x = await setup();
    const fail = (extra: Record<string, unknown>) =>
      x.alice.mutation(api.docs.createDoc, {
        ...x.op(),
        docId: newLogicalId(),
        scopeKey: x.scopeA,
        title: "ok",
        ...extra,
      });
    await expect(fail({ title: "   " })).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      fail({ tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(fail({ tags: ["bad tag"] })).rejects.toMatchObject(code("VALIDATION"));
    await expect(fail({ icon: "not an emoji" })).rejects.toMatchObject(code("VALIDATION"));
  });

  it("creates an untitled doc only when the caller says so", async () => {
    const x = await setup();
    const create = (extra: Record<string, unknown>) =>
      x.alice.mutation(api.docs.createDoc, {
        ...x.op(),
        docId: newLogicalId(),
        scopeKey: x.scopeA,
        title: "",
        ...extra,
      });
    await expect(create({})).rejects.toMatchObject(code("VALIDATION"));
    await expect(create({ untitled: false })).rejects.toMatchObject(code("VALIDATION"));
    // A title with text still needs no flag, and the flag never lets a blank-but-spaced title through
    // as a different title: it is stored empty.
    const created = await create({ untitled: true, title: "   " });
    const view = await x.get(x.alice, created.docId);
    expect(view).toMatchObject({ title: "", slug: "doc", status: "draft", access: "write" });
    // A doc that is untitled is still renamed through the strict path.
    await expect(
      x.alice.mutation(api.docs.updateDoc, {
        ...x.op(),
        docId: created.docId,
        patch: { title: "  " },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await x.alice.mutation(api.docs.updateDoc, {
      ...x.op(),
      docId: created.docId,
      patch: { title: "Named" },
    });
    expect((await x.get(x.alice, created.docId))?.title).toBe("Named");
  });

  it("update re-derives the slug, publishes on status, and is idempotent per operationId", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Old title");
    const operationId = newLogicalId();
    const r1 = await x.alice.mutation(api.docs.updateDoc, {
      ...x.w,
      operationId,
      docId: id,
      patch: { title: "New title", status: "published", tags: ["spec"] },
    });
    const r2 = await x.alice.mutation(api.docs.updateDoc, {
      ...x.w,
      operationId,
      docId: id,
      patch: { title: "New title", status: "published", tags: ["spec"] },
    });
    expect(r2).toEqual(r1);
    const view = await x.get(x.alice, id);
    expect(view).toMatchObject({ slug: "new-title", status: "published", rev: 2, tags: ["spec"] });
    expect(view?.publishedAt).toBeTypeOf("number");
  });

  it("archived docs leave listDocs unless asked", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Gone");
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: id });
    expect(await x.alice.query(api.docs.listDocs, { ...x.w, scopeKey: x.scopeA })).toHaveLength(0);
    expect(
      await x.alice.query(api.docs.listDocs, {
        ...x.w,
        scopeKey: x.scopeA,
        includeArchived: true,
      }),
    ).toHaveLength(1);
  });
});

describe("docFolders (AC3)", () => {
  it("rejects traversal names and duplicates among siblings", async () => {
    const x = await setup();
    for (const name of ["..", ".", "a/b", "a\\b", "", "x".repeat(81)]) {
      await expect(x.folder(x.alice, x.scopeA, name)).rejects.toMatchObject(code("VALIDATION"));
    }
    await x.folder(x.alice, x.scopeA, "Specs");
    await expect(x.folder(x.alice, x.scopeA, "specs")).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "folderName" },
    });
    // The same name under another parent is fine.
    const parent = await x.folder(x.alice, x.scopeA, "Parent");
    await x.folder(x.alice, x.scopeA, "Specs", parent);
  });

  it("limits nesting depth and refuses to archive a non-empty folder", async () => {
    const x = await setup();
    let parent: string | undefined;
    for (let i = 0; i < 8; i += 1) parent = await x.folder(x.alice, x.scopeA, `L${i}`, parent);
    await expect(x.folder(x.alice, x.scopeA, "too deep", parent)).rejects.toMatchObject({
      data: { code: "VALIDATION", reason: "folderDepth" },
    });
    const root = await x.folder(x.alice, x.scopeA, "Root");
    const moving = await x.folder(x.alice, x.scopeA, "Moving");
    await expect(
      x.alice.mutation(api.docFolders.updateDocFolder, {
        ...x.op(),
        folderId: moving,
        parentFolderId: parent,
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION", reason: "folderDepth" } });
    await x.doc(x.alice, x.scopeA, "In folder", { folderId: root });
    await expect(
      x.alice.mutation(api.docFolders.archiveDocFolder, { ...x.op(), folderId: root }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "notEmpty" } });
  });

  it("a ws folder is the admin's; moving a folder under its own child is refused", async () => {
    const x = await setup();
    await expect(x.folder(x.alice, "ws", "Nope")).rejects.toMatchObject(code("FORBIDDEN"));
    const company = await x.folder(x.carol, "ws", "Company");
    const a = await x.folder(x.alice, x.scopeA, "A");
    const b = await x.folder(x.alice, x.scopeA, "B", a);
    await expect(
      x.alice.mutation(api.docFolders.updateDocFolder, {
        ...x.op(),
        folderId: a,
        parentFolderId: b,
      }),
    ).rejects.toMatchObject({
      data: {
        code: "VALIDATION",
        message: "A folder cannot move into itself",
        reason: "folderCycle",
      },
    });
    await expect(x.folder(x.alice, x.scopeA, "Child in company", company)).rejects.toMatchObject({
      data: { code: "VALIDATION", reason: "folderScope" },
    });
    await expect(
      x.alice.mutation(api.docFolders.updateDocFolder, {
        ...x.op(),
        folderId: a,
        parentFolderId: company,
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION", reason: "folderScope" } });
    const guides = await x.folder(x.alice, x.scopeA, "Guides");
    await expect(
      x.alice.mutation(api.docFolders.updateDocFolder, {
        ...x.op(),
        folderId: guides,
        name: "a",
      }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "folderName" } });
  });

  it("moves a doc between folders and back to the scope root", async () => {
    const x = await setup();
    const f = await x.folder(x.alice, x.scopeA, "F");
    const id = await x.doc(x.alice, x.scopeA);
    await x.alice.mutation(api.docs.moveDoc, { ...x.op(), docId: id, folderId: f });
    expect((await x.get(x.alice, id))?.folderId).toBe(f);
    await x.alice.mutation(api.docs.moveDoc, { ...x.op(), docId: id, folderId: null });
    expect((await x.get(x.alice, id))?.folderId).toBeUndefined();
  });
});

describe("docGrants (AC4)", () => {
  it("shares a team doc view-only: the grant lists with its snapshot", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Shared");
    await x.save(x.alice, id, 0);
    await x.grant(x.alice, id, x.s.teamB);
    const grants = await x.alice.query(api.docGrants.listDocGrants, { ...x.w, docId: id });
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      granteeTeamId: x.s.teamB,
      role: "view",
      docTitle: "Shared",
      docNumber: 1,
    });
  });

  it("one row per (doc, grantee): a role change and a re-grant keep the row", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    const g1 = await x.grant(x.alice, id, x.s.teamB, "view");
    const g2 = await x.grant(x.alice, id, x.s.teamB, "edit");
    expect(g2.grantId).toBe(g1.grantId);
    expect(g2.rev).toBe(g1.rev + 1);
    await x.alice.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: id,
      granteeTeamId: x.s.teamB,
    });
    const g3 = await x.grant(x.alice, id, x.s.teamB, "view");
    expect(g3.grantId).toBe(g1.grantId);
    const rows = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "view", docStatus: "draft", docTitle: "A doc" });
    expect(rows[0]?.archivedAt).toBeUndefined();
  });

  it("revoke archives the row and scrubs the snapshot", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Secret plan", { icon: "🔒" });
    await x.grant(x.alice, id, x.s.teamB);
    await x.alice.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: id,
      granteeTeamId: x.s.teamB,
    });
    const [row] = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    expect(row).toMatchObject({ docTitle: "", docSlug: "", docStatus: "revoked" });
    expect(row?.docIcon).toBeUndefined();
    expect(row?.archivedAt).toBeTypeOf("number");
    // The scrub rides the grantee's feed as an archive operation.
    const ops = await x.operations();
    expect(
      ops.filter((o) => o.rootKind === "docGrant").map((o) => `${o.kind}:${o.scopeKey}`),
    ).toEqual([`create:${x.scopeB}`, `archive:${x.scopeB}`]);
  });

  it("snapshot fields follow title, icon and status edits", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Before");
    await x.grant(x.alice, id, x.s.teamB);
    await x.alice.mutation(api.docs.updateDoc, {
      ...x.op(),
      docId: id,
      patch: { title: "After", status: "published" },
    });
    const [row] = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    expect(row).toMatchObject({ docTitle: "After", docSlug: "after", docStatus: "published" });
  });

  it("limits a doc to 20 active grants and refuses same-team and non-team docs", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    await expect(x.grant(x.alice, id, x.s.teamA)).rejects.toMatchObject(code("VALIDATION"));
    const wsDoc = await x.doc(x.carol, "ws");
    await expect(x.grant(x.carol, wsDoc, x.s.teamB)).rejects.toMatchObject(code("VALIDATION"));

    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const teamId = newLogicalId();
      ids.push(teamId);
      await x.t.run(async (ctx) => {
        const now = Date.now();
        await ctx.db.insert("teams", {
          id: teamId,
          workspaceId: x.s.workspaceId,
          scopeKey: "ws",
          rev: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: { kind: "system", id: "system" },
          name: `T${i}`,
          key: `Z${String.fromCharCode(65 + i)}`,
        });
      });
      await x.grant(x.alice, id, teamId);
    }
    await expect(x.grant(x.alice, id, x.s.teamB)).rejects.toMatchObject({
      data: { code: "VALIDATION", reason: "grantLimit" },
    });
  });

  it("only a writer of the source scope grants; a grantee cannot re-share or revoke", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    // Carol is an admin outside team A: she reads the doc but does not write its scope.
    await expect(x.grant(x.carol, id, x.s.teamB)).rejects.toMatchObject(code("FORBIDDEN"));
    await x.grant(x.alice, id, x.s.teamB, "edit");
    await expect(
      x.carol.mutation(api.docGrants.revokeDocGrant, {
        ...x.w,
        docId: id,
        granteeTeamId: x.s.teamB,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await x.alice.query(api.docGrants.listDocGrants, { ...x.w, docId: id })).toHaveLength(1);
  });

  it("an edit grantee writes the body but gets FORBIDDEN on scope, folder and archive", async () => {
    const x = await setup();
    // A B-only reader: a fresh member of team B alone.
    const dan = await x.t.run(async (ctx) => {
      const now = Date.now();
      const memberId = newLogicalId();
      await ctx.db.insert("members", {
        id: memberId,
        workspaceId: x.s.workspaceId,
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
      return memberId;
    });
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: dan,
    });
    const danCaller = x.t.withIdentity({
      tokenIdentifier: "test|dan@example.com",
      subject: "test|dan@example.com",
      issuer: "test",
      email: "dan@example.com",
      emailVerified: true,
      name: "dan",
    });

    const id = await x.doc(x.alice, x.scopeA, "For B");
    await x.save(x.alice, id, 0, "v1");
    expect(await x.get(danCaller, id)).toBeNull();

    await x.grant(x.alice, id, x.s.teamB, "view");
    const viewed = await x.get(danCaller, id);
    expect(viewed).toMatchObject({ access: "view", title: "For B" });
    await expect(x.save(danCaller, id, 1, "nope")).rejects.toMatchObject(code("FORBIDDEN"));

    await x.grant(x.alice, id, x.s.teamB, "edit");
    expect((await x.get(danCaller, id))?.access).toBe("edit");
    await expect(x.save(danCaller, id, 1, "v2")).resolves.toEqual({ rev: 2 });
    await expect(
      danCaller.mutation(api.docs.archiveDoc, { ...x.op(), docId: id }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      danCaller.mutation(api.docs.moveDoc, { ...x.op(), docId: id, toScopeKey: x.scopeB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      danCaller.mutation(api.docs.moveDoc, { ...x.op(), docId: id, folderId: null }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      danCaller.mutation(api.docs.updateDoc, { ...x.op(), docId: id, patch: { title: "x" } }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(x.grant(danCaller, id, x.s.teamB)).rejects.toMatchObject(code("FORBIDDEN"));

    // A comment: edit grantees comment, view grantees do not.
    await expect(
      danCaller.mutation(api.comments.addComment, {
        ...x.op(),
        rootKind: "doc",
        rootId: id,
        body: "from B",
      }),
    ).resolves.toBeDefined();

    // Revoking hides the doc at once.
    await x.alice.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: id,
      granteeTeamId: x.s.teamB,
    });
    expect(await x.get(danCaller, id)).toBeNull();
    await expect(x.save(danCaller, id, 2, "gone")).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("view grantees cannot comment", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    await x.grant(x.alice, id, x.s.teamB, "view");
    // Olivia is in A as well, so create a B-only reader through the same path as above.
    const memberId = newLogicalId();
    await x.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("members", {
        id: memberId,
        workspaceId: x.s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        userId: "test|erin@example.com",
        email: "erin@example.com",
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Erin",
      });
    });
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId,
    });
    const erin = x.t.withIdentity({
      tokenIdentifier: "test|erin@example.com",
      subject: "test|erin@example.com",
      issuer: "test",
      email: "erin@example.com",
      emailVerified: true,
      name: "erin",
    });
    await expect(
      erin.mutation(api.comments.addComment, {
        ...x.op(),
        rootKind: "doc",
        rootId: id,
        body: "hi",
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });
});

describe("publish (AC5)", () => {
  it("purges the draft era: a teammate sees only rev 1, an epoch bump and no comments", async () => {
    const x = await setup();
    const aliceDraft = `user:${x.s.alice.memberId}`;
    const id = await x.doc(x.alice, aliceDraft, "Draft");
    await x.save(x.alice, id, 0, "first secret");
    await x.save(x.alice, id, 1, "second secret");
    await x.alice.mutation(api.comments.addComment, {
      ...x.op(),
      rootKind: "doc",
      rootId: id,
      body: "private note",
    });
    const before = await x.alice.query(api.docs.listDocRevisions, { ...x.w, docId: id });
    expect(before.page.map((r) => r.rev)).toEqual([2, 1]);

    const result = await x.alice.mutation(api.docs.publishDoc, {
      ...x.op(),
      docId: id,
      toScopeKey: x.scopeA,
    });
    expect(result.otEpoch).toBe(1);

    const view = await x.get(x.bob, id);
    expect(view).toMatchObject({ scopeKey: x.scopeA, otEpoch: 1, access: "write" });
    expect(view?.publishedAt).toBeTypeOf("number");

    const revisions = await x.bob.query(api.docs.listDocRevisions, { ...x.w, docId: id });
    expect(revisions.page).toHaveLength(1);
    expect(revisions.page[0]).toMatchObject({ rev: 1, source: "publish", epoch: 1 });
    const bodyRow = await x.bob.query(api.bodies.getBody, { ...x.w, rootKind: "doc", rootId: id });
    expect(bodyRow).toMatchObject({ rev: 1 });
    expect(JSON.stringify(bodyRow)).toContain("second secret");
    expect(JSON.stringify(bodyRow)).not.toContain("first secret");
    expect(
      await x.bob.query(api.comments.listComments, { ...x.w, rootKind: "doc", rootId: id }),
    ).toHaveLength(0);

    const ofDoc = (rows: { rootId: string }[]) => rows.filter((row) => row.rootId === id);
    const raw = await x.t.run(async (ctx) => ({
      revisions: ofDoc(await ctx.db.query("docRevisions").collect()),
      payloads: await ctx.db.query("docRevisionBodies").collect(),
      comments: ofDoc(await ctx.db.query("comments").collect()),
    }));
    expect(raw.revisions).toHaveLength(1);
    const kept = new Set(raw.revisions.map((row) => row.id));
    const payloads = raw.payloads.filter((row) => kept.has(row.revisionId));
    expect(payloads).toHaveLength(1);
    expect(raw.comments).toHaveLength(0);
    expect(JSON.stringify(payloads)).not.toContain("first secret");
  });

  it("publishes into a team the member writes; another team, a foreign draft and a non-draft are refused", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Draft");
    await expect(
      x.alice.mutation(api.docs.publishDoc, { ...x.op(), docId: id, toScopeKey: x.scopeB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      x.bob.mutation(api.docs.publishDoc, { ...x.op(), docId: id, toScopeKey: x.scopeA }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    const teamDoc = await x.doc(x.alice, x.scopeA);
    await expect(
      x.alice.mutation(api.docs.publishDoc, { ...x.op(), docId: teamDoc, toScopeKey: x.scopeA }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("replays by operationId", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Draft");
    await x.save(x.alice, id, 0);
    const operationId = newLogicalId();
    const args = { ...x.w, operationId, docId: id, toScopeKey: x.scopeA };
    const first = await x.alice.mutation(api.docs.publishDoc, args);
    const second = await x.alice.mutation(api.docs.publishDoc, args);
    expect(second.otEpoch).toBe(first.otEpoch);
    expect((await x.get(x.alice, id))?.otEpoch).toBe(1);
  });
});

describe("docs: a published doc never moves into drafts", () => {
  it("refuses a user: destination from a team or the workspace, even the owner's own drafts", async () => {
    const x = await setup();
    const teamDoc = await x.doc(x.alice, x.scopeA, "Team doc");
    const wsDoc = await x.doc(x.alice, "ws", "Workspace doc");
    for (const id of [teamDoc, wsDoc]) {
      await expect(
        x.alice.mutation(api.docs.moveDoc, {
          ...x.op(),
          docId: id,
          toScopeKey: `user:${x.s.alice.memberId}`,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
    expect((await x.get(x.bob, teamDoc))?.scopeKey).toBe(x.scopeA);
    expect((await x.get(x.bob, wsDoc))?.scopeKey).toBe("ws");
  });

  it("still refuses to move a draft out: it is published", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Draft");
    await expect(
      x.alice.mutation(api.docs.moveDoc, { ...x.op(), docId: id, toScopeKey: x.scopeA }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });
});

describe("doc revisions and links (AC2)", () => {
  it("keeps the last 50 revisions and serves a payload by id", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA);
    for (let rev = 0; rev < 52; rev += 1) await x.save(x.alice, id, rev, `v${rev + 1}`);
    const first = await x.alice.query(api.docs.listDocRevisions, { ...x.w, docId: id });
    expect(first.page).toHaveLength(50);
    expect(first.page[0]?.rev).toBe(52);
    expect(first.page[49]?.rev).toBe(3);
    const revision = await x.alice.query(api.docs.getDocRevision, {
      ...x.w,
      docId: id,
      revisionId: first.page[0]!.id,
    });
    expect(JSON.stringify(revision.content)).toContain("v52");
  });

  it("rebuilds docLinks from the body and lists backlinks", async () => {
    const x = await setup();
    const target = await x.doc(x.alice, x.scopeA, "Target");
    const source = await x.doc(x.alice, x.scopeA, "Source");
    const link = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "see " },
            { type: "wikiLink", attrs: { key: "DOC-1" } },
          ],
        },
      ],
    };
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: source,
      baseRev: 0,
      content: link,
    });
    const backlinks = await x.alice.query(api.docs.listBacklinks, { ...x.w, targetId: target });
    expect(backlinks.page.map((b) => b.docId)).toEqual([source]);
  });
});

describe("review hardening: backlinks, publish links and archived docs", () => {
  const link = (key: string) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "see " },
          { type: "wikiLink", attrs: { key } },
        ],
      },
    ],
  });

  it("answers an empty backlinks page for a target the caller cannot read, or that does not exist", async () => {
    const x = await setup();
    const draft = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Private");
    const key = (await x.get(x.alice, draft))!.key;
    // A team doc of Alice's links to her own draft: she can read it, so the link resolves.
    const source = await x.doc(x.alice, x.scopeA, "Source");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: source,
      baseRev: 0,
      content: link(key),
    });
    expect(
      (await x.alice.query(api.docs.listBacklinks, { ...x.w, targetId: draft })).page,
    ).toHaveLength(1);
    // Bob reads the source but not the draft: he learns nothing about what points at it.
    const hidden = await x.bob.query(api.docs.listBacklinks, { ...x.w, targetId: draft });
    expect(hidden).toEqual({ page: [], isDone: true, continueCursor: "" });
    const missing = await x.bob.query(api.docs.listBacklinks, {
      ...x.w,
      targetId: newLogicalId(),
    });
    expect(missing).toEqual({ page: [], isDone: true, continueCursor: "" });
  });

  it("publishing a draft leaves no link that points at another private draft", async () => {
    const x = await setup();
    const aliceScope = `user:${x.s.alice.memberId}`;
    const other = await x.doc(x.alice, aliceScope, "Other draft");
    const otherKey = (await x.get(x.alice, other))!.key;
    const draft = await x.doc(x.alice, aliceScope, "Draft");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: draft,
      baseRev: 0,
      content: link(otherKey),
    });
    const draftLinks = () =>
      x.t.run((ctx) =>
        ctx.db
          .query("docLinks")
          .withIndex("by_root", (q) => q.eq("rootId", draft))
          .collect(),
      );
    // While it is a draft the author's own link resolves.
    expect((await draftLinks()).map((row) => row.targetId)).toEqual([other]);

    await x.alice.mutation(api.docs.publishDoc, { ...x.op(), docId: draft, toScopeKey: x.scopeA });
    const after = await draftLinks();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ targetKey: otherKey });
    expect(after[0]?.targetId).toBeUndefined();
    // The private draft's backlinks stay hidden from everyone but its author, and empty for them.
    expect(
      (await x.bob.query(api.docs.listBacklinks, { ...x.w, targetId: other })).page,
    ).toHaveLength(0);
    expect(
      (await x.alice.query(api.docs.listBacklinks, { ...x.w, targetId: other })).page,
    ).toHaveLength(0);
  });

  it("an archived doc takes no body save and no comment add, edit or delete", async () => {
    const x = await setup();
    const id = await x.doc(x.alice, x.scopeA, "Soon archived");
    await x.save(x.alice, id, 0, "v1");
    await x.alice.mutation(api.comments.addComment, {
      ...x.op(),
      rootKind: "doc",
      rootId: id,
      body: "before the archive",
    });
    const comments = await x.alice.query(api.comments.listComments, {
      ...x.w,
      rootKind: "doc",
      rootId: id,
    });
    const commentId = comments[0]!.id;
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: id });

    await expect(x.save(x.alice, id, 1, "v2")).rejects.toMatchObject(code("CONFLICT"));
    await expect(
      x.alice.mutation(api.comments.addComment, {
        ...x.op(),
        rootKind: "doc",
        rootId: id,
        body: "after the archive",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(
      x.alice.mutation(api.comments.editComment, { ...x.op(), commentId, body: "edited" }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(
      x.alice.mutation(api.comments.deleteComment, { ...x.op(), commentId }),
    ).rejects.toMatchObject(code("CONFLICT"));
    // Nothing changed.
    expect(
      await x.alice.query(api.comments.listComments, { ...x.w, rootKind: "doc", rootId: id }),
    ).toHaveLength(1);
  });
});

describe("docs:getDocBodyAt", () => {
  it("returns the current body, a kept revision, null when pruned, and null without read access", async () => {
    const x = await setup();
    const id = await x.doc(x.olivia, x.scopeB, "Spec");
    expect(await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 0 })).toEqual({
      rev: 0,
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });

    await x.save(x.olivia, id, 0, "v1");
    await x.save(x.olivia, id, 1, "v2");
    await x.save(x.olivia, id, 2, "v3");

    expect(await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 3 })).toEqual({
      rev: 3,
      content: body("v3"),
    });
    expect(await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 1 })).toEqual({
      rev: 1,
      content: body("v1"),
    });
    expect(
      await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 0 }),
    ).toBeNull();
    expect(
      await x.alice.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 2 }),
    ).toBeNull();

    const priv = await x.doc(x.olivia, `user:${x.s.olivia.memberId}`, "Private");
    await x.save(x.olivia, priv, 0, "secret");
    expect(
      await x.alice.query(api.docs.getDocBodyAt, { ...x.w, docId: priv, bodyRev: 1 }),
    ).toBeNull();

    await x.grant(x.olivia, id, x.s.teamA, "edit");
    expect(await x.alice.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 2 })).toEqual({
      rev: 2,
      content: body("v2"),
    });

    for (let rev = 3; rev < 54; rev++) {
      await x.save(x.olivia, id, rev, `v${rev + 1}`);
    }
    expect(
      await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 1 }),
    ).toBeNull();
    expect(await x.olivia.query(api.docs.getDocBodyAt, { ...x.w, docId: id, bodyRev: 54 })).toEqual(
      { rev: 54, content: body("v54") },
    );
  });
});
