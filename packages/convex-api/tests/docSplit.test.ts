import { splitSections } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { splitDoc } from "../convex/model/docs";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { modules, seedWorkspace, type TestConvex } from "./helpers";

// "Split into documents" (docs/features/docs-bank.md): `docs:splitDoc` cuts the stored body by its
// headings into documents in a new folder, in one transaction.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Json = Record<string, any>;

const text = (value: string) => ({ type: "text", text: value });
const p = (value: string) => ({ type: "paragraph", content: value === "" ? [] : [text(value)] });
const h = (level: number, value: string) => ({
  type: "heading",
  attrs: { level },
  content: value === "" ? [] : [text(value)],
});
const doc = (...content: unknown[]) => ({ type: "doc", content });
const stored = (content: unknown) => Node.fromJSON(editorSchema, content).toJSON() as Json;

const nestedList = {
  type: "bulletList",
  content: [
    {
      type: "listItem",
      content: [
        p("outer"),
        { type: "bulletList", content: [{ type: "listItem", content: [p("inner")] }] },
      ],
    },
  ],
};
const table = {
  type: "table",
  content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p("cell")] }] }],
};
const code = { type: "codeBlock", content: [text("# not a heading")] };
const webImage = {
  type: "paragraph",
  content: [{ type: "image", attrs: { src: "https://example.com/a.png" } }],
};
const uploaded = (id: string) => ({
  type: "paragraph",
  content: [{ type: "image", attrs: { src: `attachment:${id}` } }],
});

const BODY = doc(p("intro"), h(1, "Alpha"), nestedList, table, h(1, "Beta"), code, webImage);

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: Json }).data ?? null;
  }
}

async function setup(options: { transactionLimits?: boolean } = {}) {
  const t: TestConvex = convexTest({
    schema,
    modules,
    ...(options.transactionLimits === true ? { transactionLimits: true } : {}),
  });
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity); // owner, teams A and B
  const alice = t.withIdentity(s.alice.identity); // team A
  const bob = t.withIdentity(s.bob.identity); // teams A and B
  const scopeA = `team:${s.teamA}`;
  const op = () => ({ ...w, operationId: newLogicalId() });

  const create = async (
    who: typeof alice,
    scopeKey: string,
    content: unknown,
    extra: { title?: string; folderId?: string; tags?: string[] } = {},
  ) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...op(),
      docId,
      scopeKey,
      title: "Spec",
      ...extra,
    });
    await who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content,
    });
    return docId;
  };
  const folder = async (scopeKey: string, name: string, parentFolderId?: string) => {
    const folderId = newLogicalId();
    await olivia.mutation(api.docFolders.createDocFolder, {
      ...op(),
      folderId,
      scopeKey,
      name,
      ...(parentFolderId === undefined ? {} : { parentFolderId }),
    });
    return folderId;
  };
  const body = async (who: typeof alice, docId: string) =>
    (await who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId })) as {
      rev: number;
      content: Json;
    };
  const view = (who: typeof alice, docId: string) => who.query(api.docs.getDoc, { ...w, docId });

  /** The arguments for every section of `content` (or the ones at `picks`). */
  const request = (content: unknown, docId: string, baseRev: number, picks?: number[]) => {
    const all = splitSections(content);
    return {
      ...op(),
      docId,
      baseRev,
      folderId: newLogicalId(),
      sections: all
        .filter((_, index) => picks === undefined || picks.includes(index))
        .map((section) => ({
          from: section.from,
          to: section.to,
          heading: section.heading,
          docId: newLogicalId(),
          title: section.heading,
        })),
    };
  };
  const split = (who: typeof alice, args: ReturnType<typeof request>) =>
    who.mutation(api.docs.splitDoc, args);

  const counts = () =>
    t.run(async (ctx) => ({
      docs: (await ctx.db.query("docs").collect()).length,
      folders: (await ctx.db.query("docFolders").collect()).length,
      bodies: (await ctx.db.query("bodies").collect()).length,
      operations: (await ctx.db.query("operations").collect()).length,
    }));

  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    scopeA,
    op,
    create,
    folder,
    body,
    view,
    request,
    split,
    counts,
  };
}

describe("docs:splitDoc", () => {
  it("makes one document per section in a folder named after the original", async () => {
    const x = await setup();
    const parent = await x.folder(x.scopeA, "Specs");
    const docId = await x.create(x.bob, x.scopeA, BODY, {
      folderId: parent,
      tags: ["design"],
    });
    const args = x.request(BODY, docId, 1);
    const result = await x.split(x.alice, args);
    expect(result).toEqual({ folderId: args.folderId, rev: 2 });

    const folders = await x.alice.query(api.docFolders.listDocFolders, {
      ...x.w,
      scopeKey: x.scopeA,
    });
    expect(folders.find((entry) => entry.id === args.folderId)).toMatchObject({
      name: "Spec",
      parentFolderId: parent,
    });

    const [alpha, beta] = args.sections;
    for (const [section, title] of [
      [alpha!, "Alpha"],
      [beta!, "Beta"],
    ] as const) {
      expect(await x.view(x.alice, section.docId)).toMatchObject({
        title,
        scopeKey: x.scopeA,
        folderId: args.folderId,
        tags: ["design"],
        ownerMemberId: x.s.bob.memberId,
      });
    }

    const original = (await x.body(x.alice, docId)).content;
    const keys = await Promise.all(
      args.sections.map(async (section) => (await x.view(x.alice, section.docId))!.key),
    );
    expect(stored(original)).toEqual(
      stored(
        doc(p("intro"), {
          type: "bulletList",
          content: keys.map((key, index) => ({
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "wikiLink", attrs: { key, label: args.sections[index]!.title } }],
              },
            ],
          })),
        }),
      ),
    );

    // The introduction and every new body give back the original blocks, in order.
    const parts = [original.content[0]];
    for (const section of args.sections) {
      parts.push(...(await x.body(x.alice, section.docId)).content.content);
    }
    expect(stored(doc(...parts)).content).toEqual(stored(BODY).content);
  });

  it("splits a private doc into a folder of the member's own scope", async () => {
    const x = await setup();
    const scope = `user:${x.s.alice.memberId}`;
    const docId = await x.create(x.alice, scope, BODY);
    const args = x.request(BODY, docId, 1);
    await x.split(x.alice, args);
    for (const section of args.sections) {
      expect(await x.view(x.alice, section.docId)).toMatchObject({
        scopeKey: scope,
        folderId: args.folderId,
      });
      expect(await x.view(x.bob, section.docId)).toBeNull();
    }
  });

  it("keeps the sections that were not chosen in the original", async () => {
    const x = await setup();
    const content = doc(h(2, "One"), p("1"), h(2, "Two"), p("2"), h(2, "Three"), p("3"));
    const docId = await x.create(x.alice, x.scopeA, content);
    await x.split(x.alice, x.request(content, docId, 1, [0, 2]));
    const original = (await x.body(x.alice, docId)).content.content as Json[];
    expect(original[0]!.type).toBe("bulletList");
    expect(stored(doc(...original.slice(1))).content).toEqual(
      stored(doc(h(2, "Two"), p("2"))).content,
    );
  });

  it("names empty and long headings, keeps a repeated one and numbers a taken folder name", async () => {
    const x = await setup();
    await x.folder(x.scopeA, "a-b");
    const content = doc(h(1, "Same"), h(1, "Same"), h(1, ""), h(1, "x".repeat(250)));
    const docId = await x.create(x.alice, x.scopeA, content, { title: "a/b" });
    const args = x.request(content, docId, 1);
    await x.split(x.alice, args);
    const titles = await Promise.all(
      args.sections.map(async (section) => (await x.view(x.alice, section.docId))!.title),
    );
    expect(titles).toEqual(["Same", "Same", "Untitled section 3", "x".repeat(200)]);
    const folders = await x.alice.query(api.docFolders.listDocFolders, {
      ...x.w,
      scopeKey: x.scopeA,
    });
    expect(folders.find((entry) => entry.id === args.folderId)?.name).toBe("a-b (2)");
  });

  it("creates nothing twice when the call is repeated", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    const args = x.request(BODY, docId, 1);
    const first = await x.split(x.alice, args);
    const before = await x.counts();
    expect(await x.split(x.alice, args)).toEqual(first);
    expect(await x.counts()).toEqual(before);
  });

  it("writes nothing for a stale revision or a range that is not a section", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    const before = await x.counts();
    const good = () => x.request(BODY, docId, 1);

    expect(await errorOf(() => x.split(x.alice, { ...good(), baseRev: 0 }))).toMatchObject({
      code: "CONFLICT",
    });
    const [alpha, beta] = good().sections;
    for (const sections of [
      [{ ...alpha!, from: alpha!.from + 1 }, beta!],
      [{ ...alpha!, to: beta!.to }, beta!],
      [alpha!, { ...beta!, to: 99 }],
      [beta!, alpha!],
      [alpha!, { ...alpha!, docId: newLogicalId() }],
      [alpha!],
      [alpha!, { ...beta!, docId: alpha!.docId }],
      [alpha!, { ...beta!, heading: "Another section" }],
    ]) {
      expect(await errorOf(() => x.split(x.alice, { ...good(), sections }))).toMatchObject({
        code: "VALIDATION",
      });
    }
    expect(await x.counts()).toEqual(before);
  });

  it("refuses more than 25 sections", async () => {
    const x = await setup();
    const content = doc(...Array.from({ length: 26 }, (_, index) => h(1, `S${index}`)));
    const docId = await x.create(x.alice, x.scopeA, content);
    const before = await x.counts();
    expect(await errorOf(() => x.split(x.alice, x.request(content, docId, 1)))).toMatchObject({
      code: "VALIDATION",
    });
    expect(await x.counts()).toEqual(before);
  });

  it("refuses a chosen section with an uploaded file, and splits the rest without it", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, doc(p("empty")));
    const attachmentId = await x.t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        storageId: await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])])),
        contentType: "image/png",
        size: 3,
        sha256: id,
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        state: "pending",
        createdAt: Date.now(),
      });
      return id;
    });
    const content = doc(
      uploaded(attachmentId),
      h(1, "One"),
      p("1"),
      h(1, "Pictures"),
      uploaded(attachmentId),
      h(1, "Three"),
    );
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 1,
      content,
    });
    const before = await x.counts();
    const refused = await errorOf(() => x.split(x.alice, x.request(content, docId, 2)));
    expect(refused).toMatchObject({ code: "VALIDATION" });
    expect(refused?.message).toContain("“Pictures”");
    expect(await x.counts()).toEqual(before);

    await x.split(x.alice, x.request(content, docId, 2, [0, 2]));
    const kept = (await x.body(x.alice, docId)).content.content.slice(-2);
    expect(stored(doc(...kept))).toEqual(stored(doc(h(1, "Pictures"), uploaded(attachmentId))));
  });

  it("needs write access, a live document and a folder level left", async () => {
    const x = await setup();
    const docId = await x.create(x.olivia, `team:${x.s.teamB}`, BODY);
    await x.olivia.mutation(api.docGrants.grantToTeam, {
      ...x.op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: x.s.teamA,
      role: "edit",
    });
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, docId, 1)))).toMatchObject({
      code: "FORBIDDEN",
    });

    const workspaceDoc = await x.create(x.olivia, "ws", BODY);
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, workspaceDoc, 1)))).toMatchObject({
      code: "FORBIDDEN",
    });

    const archived = await x.create(x.alice, x.scopeA, BODY);
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: archived });
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, archived, 1)))).toMatchObject({
      code: "CONFLICT",
    });

    let deepest: string | undefined;
    for (let level = 1; level <= 8; level += 1) {
      deepest = await x.folder(x.scopeA, `level ${level}`, deepest);
    }
    const deep = await x.create(x.alice, x.scopeA, BODY, { folderId: deepest! });
    const before = await x.counts();
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, deep, 1)))).toMatchObject({
      code: "VALIDATION",
    });
    expect(await x.counts()).toEqual(before);
  });

  it("refuses while the caller has an unpublished draft of the document", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    await x.bob.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId: newLogicalId(),
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(doc(p("bob's draft"))),
    });
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId,
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(doc(p("alice's draft"))),
    });
    const before = await x.counts();
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, docId, 1)))).toMatchObject({
      code: "CONFLICT",
      reason: "UNPUBLISHED_DRAFT",
    });
    expect(await x.counts()).toEqual(before);

    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    // Another member's draft never blocks.
    await x.split(x.alice, x.request(BODY, docId, 1));
  });

  it("writes nothing when the trial quota has no room for every document", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    vi.stubEnv("TRIAL_MAX_DOCS_PER_WORKSPACE", "2");
    const before = await x.counts();
    expect(await errorOf(() => x.split(x.alice, x.request(BODY, docId, 1)))).toMatchObject({
      code: "TRIAL_LIMIT_REACHED",
    });
    expect(await x.counts()).toEqual(before);
    expect((await x.body(x.alice, docId)).rev).toBe(1);
  });

  it("counts as publishing: a publish-mode doc splits and its parts inherit the mode", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    const args = x.request(BODY, docId, 1);
    await x.split(x.alice, args);
    for (const id of [docId, ...args.sections.map((section) => section.docId)]) {
      expect((await x.view(x.alice, id))?.editMode).toBe("publish");
    }
  });

  it("refuses an agent, by route and in the model", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, BODY);
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ["read", "drafts:write", "publish"],
      teamIds: [x.s.teamA],
    });
    const { operationId, ...args } = x.request(BODY, docId, 1);
    const response = await x.t.fetch("/agent/v1/docs:splitDoc", {
      method: "POST",
      headers: { authorization: `Bearer ${agent.key}` },
      body: JSON.stringify({ ...args, operationId }),
    });
    expect(response.status).toBe(404);
    expect(
      await errorOf(() =>
        runAsAgent(x.t, agent.keyHash, (ctx) =>
          splitDoc(ctx, ctx.access, x.request(BODY, docId, 1)),
        ),
      ),
    ).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
    expect((await x.body(x.alice, docId)).rev).toBe(1);
  });
});

describe("docs:splitDoc on a live session", () => {
  const append = (base: unknown, ...blocks: unknown[]) => {
    const node = Node.fromJSON(editorSchema, base);
    const tr = new Transform(node);
    for (const block of blocks) {
      tr.insert(tr.doc.content.size, Node.fromJSON(editorSchema, block));
    }
    return { steps: tr.steps.map((step) => JSON.stringify(step.toJSON())), doc: tr.doc.toJSON() };
  };

  const live = async (x: Awaited<ReturnType<typeof setup>>) => {
    const docId = await x.create(x.alice, x.scopeA, BODY);
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    let version = 1;
    let current: unknown = stored(BODY);
    const type = async (...blocks: unknown[]) => {
      const next = append(current, ...blocks);
      await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps: next.steps,
      });
      version += next.steps.length;
      current = next.doc;
    };
    return { docId, type, text: () => current as Json };
  };
  const revisions = (x: Awaited<ReturnType<typeof setup>>, docId: string) =>
    x.t.run(async (ctx) =>
      (await ctx.db.query("docRevisionBodies").collect())
        .filter((row) => row.rootId === docId)
        .map((row) => JSON.parse(row.contentJson) as Json),
    );

  it("cuts the session's text, ends the session and keeps the whole original in history", async () => {
    const x = await setup();
    const session = await live(x);
    await session.type(h(1, "Gamma"), p("typed live"));
    const whole = session.text();
    const args = x.request(whole, session.docId, 1);
    await x.split(x.alice, args);

    expect((await x.view(x.alice, session.docId))?.otSession).toBeUndefined();
    const gamma = args.sections.at(-1)!;
    expect((await x.body(x.alice, gamma.docId)).content.content).toEqual(
      stored(doc(h(1, "Gamma"), p("typed live"))).content,
    );
    expect(await revisions(x, session.docId)).toContainEqual(whole);
  });

  it("cuts an oversized session, whose text the stored body does not hold", async () => {
    const x = await setup();
    const session = await live(x);
    // One step holds at most 64 KiB and one submit 256 KiB.
    const long = (letter: string) => Array.from({ length: 4 }, () => p(letter.repeat(50_000)));
    for (const [title, letter] of [
      ["Long one", "a"],
      ["Long two", "b"],
      ["Long three", "c"],
    ] as const) {
      await session.type(h(1, title), ...long(letter));
    }
    const whole = session.text();
    const args = x.request(whole, session.docId, 1);
    await x.split(x.alice, args);

    const parts = [(await x.body(x.alice, session.docId)).content.content[0]];
    for (const section of args.sections) {
      parts.push(...(await x.body(x.alice, section.docId)).content.content);
    }
    expect(stored(doc(...parts))).toEqual(stored(whole));
    expect((await x.view(x.alice, session.docId))?.otSession).toBeUndefined();
    expect(await revisions(x, session.docId)).toContainEqual(whole);
  });

  it("writes nothing when a section, or what stays, is over the size of one doc", async () => {
    const x = await setup();
    const session = await live(x);
    await session.type(h(1, "Huge"));
    for (let index = 0; index < 3; index += 1) {
      await session.type(...Array.from({ length: 4 }, () => p("a".repeat(50_000))));
    }
    const before = await x.counts();
    const refusal = async (picks: number[]) =>
      await errorOf(() => x.split(x.alice, x.request(session.text(), session.docId, 1, picks)));
    expect(await refusal([0, 2])).toMatchObject({
      code: "VALIDATION",
      message: expect.stringContaining("“Huge” is over the size limit"),
    });
    expect(await refusal([0, 1])).toMatchObject({
      code: "VALIDATION",
      message: "The original would still be over the size limit. Choose more sections.",
    });
    expect(await x.counts()).toEqual(before);
    expect((await x.view(x.alice, session.docId))?.otSession).toBeDefined();
  });

  it("refuses a section that someone replaced in the live text", async () => {
    const x = await setup();
    const session = await live(x);
    await session.type(h(1, "Theirs"), p("typed after the list was shown"));
    const args = x.request(session.text(), session.docId, 1);
    args.sections.at(-1)!.heading = "Mine";
    const before = await x.counts();
    expect(await errorOf(() => x.split(x.alice, args))).toMatchObject({
      code: "VALIDATION",
      message: "This doc changed. Check the list and try again.",
    });
    expect(await x.counts()).toEqual(before);
  });

  it("refuses a stale revision without ending the session", async () => {
    const x = await setup();
    const session = await live(x);
    await session.type(h(1, "Gamma"));
    const before = await x.counts();
    expect(
      await errorOf(() => x.split(x.alice, x.request(session.text(), session.docId, 0))),
    ).toMatchObject({ code: "CONFLICT" });
    expect(await x.counts()).toEqual(before);
    expect((await x.view(x.alice, session.docId))?.otSession).toBeDefined();
  });
});

describe("docs:splitDoc at its largest", () => {
  it("fits one transaction with 25 sections and a body near 512 KB", async () => {
    const x = await setup({ transactionLimits: true });
    const content = doc(
      ...Array.from({ length: 25 }, (_, index) => [
        h(1, `Section ${index}`),
        ...Array.from({ length: 20 }, () => p("x".repeat(950))),
      ]).flat(),
    );
    const bytes = JSON.stringify(stored(content)).length;
    expect(bytes).toBeGreaterThan(500_000);
    expect(bytes).toBeLessThan(524_288);
    const docId = await x.create(x.alice, x.scopeA, content);
    const args = x.request(content, docId, 1);
    await x.split(x.alice, args);
    expect((await x.body(x.alice, args.sections[24]!.docId)).content.content).toHaveLength(21);
  });
});
