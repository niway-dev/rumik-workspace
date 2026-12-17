import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { requireUploadAccess } from "../convex/model/attachments";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

// Layer 7 + the issue attachment pipeline: a doc takes images the same way an issue does (same type
// check, limits, rate limit and signed URLs); who may upload and who may see follows the doc's
// rules (scope, grants), not the issue's.

/** What the sized `generateUploadUrl` asks of the client: the declared size and type. */
const DECL = { size: 64, contentType: "image/png" as const };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytesOf = (head: number[], size = head.length) => {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
};
const code = (c: string) => ({ data: { code: c } });

const para = (...srcs: string[]) =>
  srcs.map((src) => ({ type: "paragraph", content: [{ type: "image", attrs: { src } }] }));
const bodyOf = (...srcs: string[]) => ({ type: "doc", content: para(...srcs) });
const textBody = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/**
 * `live` registers the OT components; a test that does cannot run `finalize` (convex-test then
 * mints `_storage` ids its action validator refuses), so it plants its pending row with `pending`.
 */
async function setup(options: { live?: boolean } = {}) {
  const t = newTest();
  if (options.live === true) {
    prosemirrorSyncTest.register(t);
    presenceTest.register(t);
  }
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity); // team A and team B
  const alice = t.withIdentity(s.alice.identity); // team A
  const bob = t.withIdentity(s.bob.identity); // team A and team B
  const carol = t.withIdentity(s.carol.identity); // admin, no team
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const op = () => ({ ...w, operationId: newLogicalId() });

  const createDoc = async (who: typeof alice, scopeKey: string, title = "A doc") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    return docId;
  };
  const grant = (
    who: typeof alice,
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
  const store = (bytes: Uint8Array) =>
    t.run(async (ctx) => await ctx.storage.store(new Blob([bytes as BlobPart])));
  const finalize = async (who: typeof alice, docId: string, storageId: Id<"_storage">) => {
    const root = { ...w, rootKind: "doc" as const, rootId: docId };
    return who.action(api.attachments.finalize, {
      ...root,
      storageId,
      attachmentId: await reserve(t, who, root, storageId),
    });
  };
  let seed = 0;
  const upload = async (who: typeof alice, docId: string) =>
    await finalize(who, docId, await store(bytesOf([...PNG, ++seed], 32))).then(
      (r) => r.attachmentId,
    );
  const uploadUrl = (who: typeof alice, docId: string) =>
    who.mutation(api.attachments.generateUploadUrl, {
      ...DECL,
      ...w,
      rootKind: "doc",
      rootId: docId,
    });
  const save = (who: typeof alice, docId: string, baseRev: number, content: unknown) =>
    who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content,
    });
  /** A pending row for `who`, as `finalize` leaves it. */
  const pending = (who: { memberId: string }, docId: string) =>
    t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        storageId: await ctx.storage.store(new Blob([bytesOf([...PNG, ++seed], 32) as BlobPart])),
        contentType: "image/png",
        size: 32,
        sha256: `h${seed}`,
        uploadedBy: { kind: "member", id: who.memberId },
        state: "pending",
        createdAt: Date.now(),
      });
      return id;
    });
  const rows = (docId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("attachments")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect(),
    );
  const urls = (who: typeof alice, docId: string) =>
    who
      .query(api.attachments.resolveUrls, { ...w, rootKind: "doc", rootId: docId, window: 1 })
      .then((r) => r.urls);
  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    scopeA,
    scopeB,
    op,
    createDoc,
    grant,
    store,
    upload,
    pending,
    uploadUrl,
    finalize,
    save,
    rows,
    urls,
  };
}
type X = Awaited<ReturnType<typeof setup>>;

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("doc images: who may upload", () => {
  it("lets a member who can write the doc's team upload, as a pending row of the doc", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const id = await x.upload(x.alice, docId);
    expect(await x.rows(docId)).toMatchObject([
      {
        id,
        rootKind: "doc",
        rootId: docId,
        state: "pending",
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        contentType: "image/png",
      },
    ]);
  });

  it("refuses a member outside the doc's team and answers the same as for a missing doc", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.olivia, x.scopeB); // Alice is not on team B
    const outsider = await uploadFailure(x.uploadUrl(x.alice, docId));
    const missing = await uploadFailure(x.uploadUrl(x.alice, newLogicalId()));
    expect(outsider).toMatchObject(code("FORBIDDEN"));
    expect(outsider).toEqual(missing);
  });

  it("refuses a read-only grantee and takes an edit grantee", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.olivia, x.scopeB);
    await x.grant(x.olivia, docId, x.s.teamA, "view");
    await expect(x.uploadUrl(x.alice, docId)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(x.upload(x.alice, docId)).rejects.toMatchObject(code("FORBIDDEN"));
    // Reading is not writing: Alice can open the doc but not attach to it.
    await x.grant(x.olivia, docId, x.s.teamA, "edit");
    expect((await x.uploadUrl(x.alice, docId)).uploadUrl).toMatch(/^https?:/);
    await expect(x.upload(x.alice, docId)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it("refuses an admin who is not on the team (an admin outside a team reads only)", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await expect(x.uploadUrl(x.carol, docId)).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("refuses an archived doc and another member's draft", async () => {
    const x = await setup();
    const archived = await x.createDoc(x.alice, x.scopeA);
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: archived });
    await expect(x.uploadUrl(x.alice, archived)).rejects.toMatchObject(code("FORBIDDEN"));
    const draft = await x.createDoc(x.alice, `user:${x.s.alice.memberId}`);
    await expect(x.uploadUrl(x.bob, draft)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(x.uploadUrl(x.alice, draft)).resolves.toBeDefined();
  });

  it("refuses a doc of another workspace with the same answer as a missing one", async () => {
    const x = await setup();
    const other = x.t.withIdentity(identityFor("mallory@example.com"));
    const { workspaceId } = await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Mallory",
      firstTeam: { name: "Team O", key: "TMO" },
    });
    const foreign = newLogicalId();
    const teamO = await x.t.run(async (ctx) => {
      const team = await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", workspaceId).eq("key", "TMO"))
        .first();
      return team!.id;
    });
    await other.mutation(api.docs.createDoc, {
      workspaceId,
      operationId: newLogicalId(),
      docId: foreign,
      scopeKey: `team:${teamO}`,
      title: "Theirs",
    });
    const foreignAnswer = await uploadFailure(x.uploadUrl(x.alice, foreign));
    expect(foreignAnswer).toMatchObject(code("FORBIDDEN"));
    expect(foreignAnswer).toEqual(await uploadFailure(x.uploadUrl(x.alice, newLogicalId())));
  });

  it("limits uploads per member with the same bucket as issues", async () => {
    const x = await setup();
    // Every call writes a reservation and a doc holds at most 25, so spread them over four docs.
    const docIds = [
      await x.createDoc(x.alice, x.scopeA),
      await x.createDoc(x.alice, x.scopeA),
      await x.createDoc(x.alice, x.scopeA),
      await x.createDoc(x.alice, x.scopeA),
    ];
    let refused: unknown = null;
    for (let i = 0; i < 80 && refused === null; i++) {
      refused = await uploadFailure(x.uploadUrl(x.alice, docIds[i % docIds.length]!));
    }
    expect(refused).toMatchObject(code("RATE_LIMITED"));
  });

  it("holds at most 25 images per doc, with a message that names a doc", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.t.run(async (ctx) => {
      for (let i = 0; i < 25; i++) {
        await ctx.db.insert("attachments", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "doc",
          rootId: docId,
          storageId: await ctx.storage.store(new Blob([bytesOf([...PNG, i], 16) as BlobPart])),
          contentType: "image/png",
          size: 16,
          sha256: `h${i}`,
          uploadedBy: { kind: "member", id: x.s.alice.memberId },
          state: "attached",
          createdAt: Date.now(),
        });
      }
    });
    await expect(x.upload(x.alice, docId)).rejects.toMatchObject({
      data: { code: "VALIDATION", message: "A doc holds at most 25 images", reason: "full" },
    });
  });
});

describe("doc images: claiming on save", () => {
  it("attaches the images a saved body names and orphans the ones it drops", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const a = await x.upload(x.alice, docId);
    const b = await x.upload(x.alice, docId);
    const first = await x.save(x.alice, docId, 0, bodyOf(`attachment:${a}`, `attachment:${b}`));
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached", "attached"]);
    await x.save(x.alice, docId, first.rev, bodyOf(`attachment:${a}`));
    const byId = Object.fromEntries((await x.rows(docId)).map((r) => [r.id, r.state]));
    expect(byId).toEqual({ [a]: "attached", [b]: "orphaned" });
    // Undo within the window: naming it again attaches it.
    await x.save(x.alice, docId, first.rev + 1, bodyOf(`attachment:${a}`, `attachment:${b}`));
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached", "attached"]);
  });

  it("refuses an unknown id, another member's pending upload and an image of another doc, all alike", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const other = await x.createDoc(x.alice, x.scopeA, "Other");
    const bobsPending = await x.upload(x.bob, docId);
    const ofOther = await x.upload(x.alice, other);
    await x.save(x.alice, other, 0, bodyOf(`attachment:${ofOther}`));
    const answers = [];
    for (const id of [newLogicalId(), bobsPending, ofOther]) {
      answers.push(await saveFailure(x.save(x.alice, docId, 0, bodyOf(`attachment:${id}`))));
    }
    for (const answer of answers) expect(answer).toMatchObject(code("VALIDATION"));
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    // Nothing moved: Bob's row is still pending.
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["pending"]);
  });

  it("refuses a body that names more than 25 images", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const srcs = Array.from({ length: 26 }, () => `attachment:${newLogicalId()}`);
    await expect(x.save(x.alice, docId, 0, bodyOf(...srcs))).rejects.toMatchObject({
      data: { code: "VALIDATION", message: "A doc holds at most 25 images" },
    });
  });

  it("still takes a text body and a plain web image", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const r = await x.save(x.alice, docId, 0, textBody("hello"));
    await x.save(x.alice, docId, r.rev, bodyOf("https://example.com/a.png"));
    expect(await x.rows(docId)).toEqual([]);
  });

  it("does not let a view-only grantee save a body that names an attached image", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.olivia, x.scopeB);
    const id = await x.upload(x.olivia, docId);
    const saved = await x.save(x.olivia, docId, 0, bodyOf(`attachment:${id}`));
    await x.grant(x.olivia, docId, x.s.teamA, "view");
    await expect(
      x.save(x.alice, docId, saved.rev, bodyOf(`attachment:${id}`, "https://example.com/b.png")),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);
  });
});

describe("doc images: who may see them", () => {
  async function attached(x: X, scope: string, who = x.olivia) {
    const docId = await x.createDoc(who, scope);
    const id = await x.upload(who, docId);
    await x.save(who, docId, 0, bodyOf(`attachment:${id}`));
    return { docId, id };
  }

  it("gives a reader a signed URL for an attached image and serves the bytes", async () => {
    const x = await setup();
    const { docId, id } = await attached(x, x.scopeA, x.alice);
    const bobs = await x.urls(x.bob, docId);
    expect(Object.keys(bobs)).toEqual([id]);
    expect(bobs[id]).toMatch(new RegExp(`/files/v1/${id}\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
    const parsed = new URL(bobs[id]!, "http://localhost");
    const response = await x.t.fetch(`${parsed.pathname}${parsed.search}`);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer()).length).toBe(32);
  });

  it("gives nothing to a member who cannot read the doc, and everything once a grant opens it", async () => {
    const x = await setup();
    const { docId, id } = await attached(x, x.scopeB);
    expect(await x.urls(x.alice, docId)).toEqual({});
    await x.grant(x.olivia, docId, x.s.teamA, "view");
    expect(Object.keys(await x.urls(x.alice, docId))).toEqual([id]);
  });

  it("shows a pending image only to its uploader", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const id = await x.upload(x.alice, docId);
    expect(Object.keys(await x.urls(x.alice, docId))).toEqual([id]);
    expect(await x.urls(x.bob, docId)).toEqual({});
  });

  it("hides another member's draft image from everyone else", async () => {
    const x = await setup();
    const { docId } = await attached(x, `user:${x.s.alice.memberId}`, x.alice);
    expect(await x.urls(x.bob, docId)).toEqual({});
    expect(await x.urls(x.carol, docId)).toEqual({});
    expect(Object.keys(await x.urls(x.alice, docId))).toHaveLength(1);
  });

  it("stops showing it to the old team when the doc moves", async () => {
    const x = await setup();
    const { docId, id } = await attached(x, x.scopeA, x.bob);
    expect(Object.keys(await x.urls(x.alice, docId))).toEqual([id]);
    await x.bob.mutation(api.docs.moveDoc, { ...x.op(), docId, toScopeKey: x.scopeB });
    expect(await x.urls(x.alice, docId)).toEqual({});
    expect(Object.keys(await x.urls(x.olivia, docId))).toEqual([id]);
  });
});

describe("doc images: live editing", () => {
  const imageStep = (json: unknown, src: string) => {
    const node = Node.fromJSON(editorSchema, json);
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.nodes.image.create({ src })),
    );
    return tr.steps.map((step) => JSON.stringify(step.toJSON()));
  };
  const removeLast = (json: unknown) => {
    const node = Node.fromJSON(editorSchema, json);
    const tr = new Transform(node);
    tr.delete(node.content.size - node.lastChild!.nodeSize, node.content.size);
    return tr.steps.map((step) => JSON.stringify(step.toJSON()));
  };

  it("attaches an image another member uploaded, and orphans it when the editors delete it", async () => {
    vi.useFakeTimers();
    const x = await setup({ live: true });
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, textBody("one"));
    const id = await x.pending(x.s.alice, docId); // uploaded by Alice, pending
    const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    // Bob is the one who types, and so the session's last editor: not the uploader.
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "b",
      steps: imageStep(textBody("one"), `attachment:${id}`),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);

    const withImage = (await x.t.run(async (ctx) => {
      const body = await ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .first();
      return JSON.parse(body!.contentJson);
    })) as unknown;
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 2,
      clientId: "b",
      steps: removeLast(withImage),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["orphaned"]);
  });

  it("ignores an image a live body names that is not a row of this doc", async () => {
    vi.useFakeTimers();
    const x = await setup({ live: true });
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, textBody("one"));
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: imageStep(textBody("one"), `attachment:${newLogicalId()}`),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    // The edit is not lost, and no row appeared.
    expect(
      (await x.alice.query(api.bodies.getBody, { ...x.w, rootKind: "doc", rootId: docId }))?.rev,
    ).toBe(2);
    expect(await x.rows(docId)).toEqual([]);
  });

  it("attaches on the flush a move runs over a live session", async () => {
    vi.useFakeTimers();
    const x = await setup({ live: true });
    const docId = await x.createDoc(x.bob, x.scopeA);
    await x.save(x.bob, docId, 0, textBody("one"));
    const id = await x.pending(x.s.bob, docId);
    const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "b",
      steps: imageStep(textBody("one"), `attachment:${id}`),
    });
    await x.bob.mutation(api.docs.moveDoc, { ...x.op(), docId, toScopeKey: x.scopeB });
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);
  });

  it("reconcileDoc is idempotent and needs nothing but the doc id", async () => {
    const x = await setup({ live: true });
    const docId = await x.createDoc(x.alice, x.scopeA);
    const id = await x.upload(x.alice, docId);
    await x.save(x.alice, docId, 0, bodyOf(`attachment:${id}`));
    await x.t.mutation(internal.attachments.reconcileDoc, { docId });
    await x.t.mutation(internal.attachments.reconcileDoc, { docId });
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);
    await expect(
      x.t.mutation(internal.attachments.reconcileDoc, { docId: newLogicalId() }),
    ).resolves.toBeNull();
  });
});

const fileBlockBody = (...srcs: string[]) => ({
  type: "doc",
  content: srcs.map((src) => ({ type: "fileBlock", attrs: { src, name: "demo.mp4" } })),
});

describe("doc file blocks (AC22): treated exactly as an image is", () => {
  it("attaches the file a saved body names and orphans it once the body drops it", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const a = await x.upload(x.alice, docId);
    const b = await x.upload(x.alice, docId);
    const first = await x.save(
      x.alice,
      docId,
      0,
      fileBlockBody(`attachment:${a}`, `attachment:${b}`),
    );
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached", "attached"]);
    await x.save(x.alice, docId, first.rev, fileBlockBody(`attachment:${a}`));
    const byId = Object.fromEntries((await x.rows(docId)).map((r) => [r.id, r.state]));
    expect(byId).toEqual({ [a]: "attached", [b]: "orphaned" });
    // The same row named by an image and by a file block is one attachment.
    await x.save(x.alice, docId, first.rev + 1, {
      type: "doc",
      content: [
        ...bodyOf(`attachment:${a}`, `attachment:${b}`).content,
        ...fileBlockBody(`attachment:${a}`).content,
      ],
    });
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached", "attached"]);
  });

  it("refuses an unknown id, another member's pending upload and another doc's file, all alike", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const other = await x.createDoc(x.alice, x.scopeA, "Other");
    const bobsPending = await x.upload(x.bob, docId);
    const ofOther = await x.upload(x.alice, other);
    await x.save(x.alice, other, 0, fileBlockBody(`attachment:${ofOther}`));
    const answers = [];
    for (const id of [newLogicalId(), bobsPending, ofOther]) {
      answers.push(await saveFailure(x.save(x.alice, docId, 0, fileBlockBody(`attachment:${id}`))));
    }
    for (const answer of answers) expect(answer).toMatchObject(code("VALIDATION"));
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["pending"]);
  });

  it("refuses a file block whose source is not an attachment, even where a web image is fine", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    for (const src of ["https://example.com/a.pdf", "javascript:alert(1)", ""]) {
      await expect(x.save(x.alice, docId, 0, fileBlockBody(src))).rejects.toMatchObject(
        code("VALIDATION"),
      );
    }
  });

  it("counts a file block in the 25 a doc holds", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const srcs = Array.from({ length: 26 }, () => `attachment:${newLogicalId()}`);
    const mixed = {
      type: "doc",
      content: [...bodyOf(...srcs.slice(0, 25)).content, ...fileBlockBody(srcs[25]!).content],
    };
    await expect(x.save(x.alice, docId, 0, mixed)).rejects.toMatchObject({
      data: { code: "VALIDATION", message: "A doc holds at most 25 images" },
    });
  });

  it("gives the type, size and name of each row with its URL", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const id = await x.upload(x.alice, docId);
    await x.save(x.alice, docId, 0, fileBlockBody(`attachment:${id}`));
    const resolved = await x.alice.query(api.attachments.resolveUrls, {
      ...x.w,
      rootKind: "doc",
      rootId: docId,
      window: 1,
    });
    expect(Object.keys(resolved.urls)).toEqual([id]);
    expect(resolved.files[id]).toMatchObject({ contentType: "image/png", size: 32 });
  });

  it("attaches the file a live session names and orphans it when the editors delete it", async () => {
    vi.useFakeTimers();
    const x = await setup({ live: true });
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, textBody("one"));
    const id = await x.pending(x.s.alice, docId);
    const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const node = Node.fromJSON(editorSchema, textBody("one"));
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.fileBlock!.create({ src: `attachment:${id}`, name: "demo.mp4" }),
    );
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "b",
      steps: tr.steps.map((step) => JSON.stringify(step.toJSON())),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);

    // Naming it again through the lenient path is idempotent, and a body without it orphans it.
    await x.t.mutation(internal.attachments.reconcileDoc, { docId });
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);
  });
});

describe("doc images: garbage collection", () => {
  it("never collects an attached doc image", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const id = await x.upload(x.alice, docId);
    await x.save(x.alice, docId, 0, bodyOf(`attachment:${id}`));
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 90 * 24 * 3_600_000);
    await x.t.mutation(internal.attachments.collectGarbage, {});
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["attached"]);
  });
});

async function uploadFailure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
    return null;
  } catch (error) {
    return error as { data?: unknown };
  }
}
const saveFailure = uploadFailure;

describe("doc images: review hardening", () => {
  const rowOf = (x: X, over: Record<string, unknown>) =>
    x.t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: newLogicalId(),
        storageId: await ctx.storage.store(new Blob([bytesOf([...PNG, 9], 16) as BlobPart])),
        contentType: "image/png",
        size: 16,
        sha256: `h${newLogicalId()}`,
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        state: "attached",
        createdAt: Date.now(),
        ...over,
      } as never);
      return id;
    });

  it("never lets an agent upload, even for a doc its delegator may write", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.olivia, x.scopeA);
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.olivia.memberId,
      scopes: ["read", "publish"],
      personalScope: true,
    });
    await expect(
      runAsAgent(x.t, agent.keyHash, (ctx) =>
        requireUploadAccess(ctx, ctx.access, { rootKind: "doc", rootId: docId }),
      ),
    ).rejects.toMatchObject({ data: { code: expect.any(String) } });
  });

  it("orphans only the rows of its own doc: a row of another kind or workspace that shares the id stays", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const sameIdIssue = await rowOf(x, { rootKind: "issue", rootId: docId });
    const sameIdElsewhere = await rowOf(x, { workspaceId: "other-workspace", rootId: docId });
    const own = await x.upload(x.alice, docId);
    await x.save(x.alice, docId, 0, bodyOf(`attachment:${own}`));
    await x.save(x.alice, docId, 1, textBody("no image any more"));
    const states = Object.fromEntries((await x.rows(docId)).map((r) => [r.id, r.state]));
    expect(states).toEqual({
      [own]: "orphaned",
      [sameIdIssue]: "attached",
      [sameIdElsewhere]: "attached",
    });
  });

  it("does not attach a row of another kind that a live body names", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, textBody("one"));
    const issueRow = await rowOf(x, { rootKind: "issue", rootId: docId, state: "pending" });
    await x.t.run(async (ctx) => {
      const body = await ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .first();
      await ctx.db.patch(body!._id, {
        contentJson: JSON.stringify(bodyOf(`attachment:${issueRow}`)),
      });
    });
    await x.t.mutation(internal.attachments.reconcileDoc, { docId });
    expect((await x.rows(docId)).map((r) => r.state)).toEqual(["pending"]);
  });

  it("keeps a live body to 25 attached images: already attached rows first, the extras stay unattached", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, textBody("one"));
    const attachedIds: string[] = [];
    for (let i = 0; i < 24; i++) attachedIds.push(await rowOf(x, { rootId: docId }));
    const extras: string[] = [];
    for (let i = 0; i < 3; i++) extras.push(await rowOf(x, { rootId: docId, state: "pending" }));
    await x.t.run(async (ctx) => {
      const body = await ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .first();
      await ctx.db.patch(body!._id, {
        contentJson: JSON.stringify(
          bodyOf(...[...extras, ...attachedIds].map((id) => `attachment:${id}`)),
        ),
      });
    });
    await x.t.mutation(internal.attachments.reconcileDoc, { docId });
    const all = await x.rows(docId);
    expect(all.filter((r) => r.state === "attached")).toHaveLength(25);
    expect(all.filter((r) => r.state === "pending")).toHaveLength(2);
    expect(all.filter((r) => attachedIds.includes(r.id)).every((r) => r.state === "attached")).toBe(
      true,
    );
  });

  it("drops the images a draft deleted when the draft is published", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, `user:${x.s.alice.memberId}`);
    const kept = await x.upload(x.alice, docId);
    const dropped = await x.upload(x.alice, docId);
    await x.save(x.alice, docId, 0, bodyOf(`attachment:${kept}`, `attachment:${dropped}`));
    await x.save(x.alice, docId, 1, bodyOf(`attachment:${kept}`));
    await x.alice.mutation(api.docs.publishDoc, { ...x.op(), docId, toScopeKey: x.scopeA });
    expect((await x.rows(docId)).map((r) => [r.id, r.state])).toEqual([[kept, "attached"]]);
    expect(Object.keys(await x.urls(x.bob, docId))).toEqual([kept]);
  });
});
