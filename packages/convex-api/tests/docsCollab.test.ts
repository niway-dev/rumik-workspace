import { newLogicalId } from "@rumik/domain/scope";
import { splitSections } from "@rumik/domain/docs";
import { mentionTextNode, neutralizeMentionLabels } from "@rumik/markdown/mentions";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, components } from "../convex/_generated/api";
import { OT_REVISION_EVERY_MS, requireMember } from "../convex/lib/docOt";
import type { Access } from "../convex/lib/guard";
import { MAX_DOC_REVISIONS } from "../convex/model/docBodies";
import schema from "../convex/schema";
import { modules, newTest, seedWorkspace } from "./helpers";

// Layer 7.4, server half (AC13, AC14): the solo -> OT handover, the guarded component wrappers,
// scheduled materialization, the three-way `mergeIncoming`, `Publish` over a live session and the
// presence room, all inside convex-test's edge-runtime (V8, no DOM).

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({
    type: "paragraph",
    content: text === "" ? [] : [{ type: "text", text }],
  })),
});

async function setup(t = newTest()) {
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const scopeA = `team:${s.teamA}`;
  const create = async (who: typeof alice, scopeKey: string, text = "hello") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title: "Spec",
    });
    await who.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: doc(text),
    });
    return docId;
  };
  const body = (who: typeof alice, docId: string) =>
    who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });
  return { t, s, w, olivia, alice, bob, scopeA, create, body };
}

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (
      (error as { data?: { code?: string; reason?: string; [key: string]: unknown } }).data ?? null
    );
  }
}

const stepsOf = (tr: Transform) => tr.steps.map((step) => JSON.stringify(step.toJSON()));

/** The steps that append `text` as a new paragraph to `json`. */
function appendParagraph(json: unknown, text: string): string[] {
  const node = Node.fromJSON(editorSchema, json);
  const tr = new Transform(node);
  tr.insert(node.content.size, editorSchema.nodes.paragraph.create(null, editorSchema.text(text)));
  return stepsOf(tr);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("enterOt and the OT_ACTIVE guard (AC14, race 1)", () => {
  it("opens a session once, refuses saveBody with OT_ACTIVE and replays through OT", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const first = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    expect(first.baseBodyRev).toBe(1);
    // A second editor joins the same session.
    expect(await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId })).toEqual(first);

    const view = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(view?.otSession).toMatchObject({ epoch: first.otEpoch, baseBodyRev: 1 });
    expect(view?.otSession).not.toHaveProperty("materializeJobId");

    // Editor 1 still has unsaved solo typing: its save is refused with what it needs to replay.
    const refused = await errorOf(() =>
      x.alice.mutation(api.bodies.saveBody, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 1,
        content: doc("one", "typed alone"),
      }),
    );
    expect(refused).toMatchObject({
      code: "CONFLICT",
      reason: "OT_ACTIVE",
      otEpoch: first.otEpoch,
      baseBodyRev: 1,
    });

    // ... and replays its unsaved steps into OT: the typed text lands, nothing is lost.
    const result = await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch: first.otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "typed alone"),
    });
    expect(result.status).toBe("synced");
  });

  it("seeds an unsaved doc from the empty document and needs write access", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: x.scopeA,
      title: "Empty",
    });
    expect(await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId })).toMatchObject({
      baseBodyRev: 0,
    });
    // Carol is an admin of no team: she reads team docs, never edits them.
    const carol = x.t.withIdentity(x.s.carol.identity);
    expect(
      await errorOf(() => carol.mutation(api.docsCollab.enterOt, { ...x.w, docId })),
    ).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses an outsider and a stale epoch", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const stale = await errorOf(() =>
      x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch: otEpoch - 1 }),
    );
    expect(stale).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
    const other = x.t.withIdentity({ ...x.s.alice.identity, tokenIdentifier: "https://x|nobody" });
    expect(
      await errorOf(() => other.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })),
    ).not.toBeNull();
  });
});

describe("the five guarded component wrappers", () => {
  it("syncs steps between two editors and rejects a stale version with needs-rebase", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const args = { ...x.w, docId, otEpoch };
    expect(await x.alice.query(api.docsCollab.latestVersion, args)).toBe(1);

    const a = await x.alice.mutation(api.docsCollab.submitSteps, {
      ...args,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "from alice"),
    });
    expect(a.status).toBe("synced");
    // Bob was still at version 1: he is told to rebase over Alice's step.
    const b = await x.bob.mutation(api.docsCollab.submitSteps, {
      ...args,
      version: 1,
      clientId: "b",
      steps: appendParagraph(doc("one"), "from bob"),
    });
    expect(b.status).toBe("needs-rebase");
    expect(await x.bob.query(api.docsCollab.getSteps, { ...args, version: 1 })).toMatchObject({
      version: 2,
    });
    const snapshot = await x.bob.query(api.docsCollab.getSnapshot, args);
    expect(snapshot).toMatchObject({ version: 1 });
  });

  it("validates what a client submits: step shape and sizes, snapshot shape and size", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const args = { ...x.w, docId, otEpoch };
    const submit = (steps: string[]) =>
      errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSteps, {
          ...args,
          version: 1,
          clientId: "a",
          steps,
        }),
      );
    expect(await submit([])).toMatchObject({ code: "VALIDATION" });
    expect(await submit(["not json"])).toMatchObject({ code: "VALIDATION" });
    expect(await submit([JSON.stringify({ stepType: "nope" })])).toMatchObject({
      code: "VALIDATION",
    });
    expect(await submit(["x".repeat(70_000)])).toMatchObject({ code: "VALIDATION" });

    const snap = (content: string) =>
      errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSnapshot, { ...args, version: 1, content }),
      );
    expect(await snap("not json")).toMatchObject({ code: "VALIDATION" });
    expect(await snap(JSON.stringify({ type: "doc", content: [{ type: "bogus" }] }))).toMatchObject(
      {
        code: "VALIDATION",
      },
    );
    expect(await snap("x".repeat(600_000))).toMatchObject({ code: "VALIDATION" });
  });
});

describe("scheduled materialization (AC14, race 2)", () => {
  it("writes the OT state into bodies even when every client vanishes, then closes the session", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "typed in OT"),
    });
    // The solo body is stale until the job runs; every client is gone.
    expect((await x.body(x.alice, docId))?.rev).toBe(1);

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const materialized = await x.body(x.alice, docId);
    expect(materialized?.rev).toBe(2);
    expect(JSON.stringify(materialized?.content)).toContain("typed in OT");
    // Still inside the grace window: the session is open and solo saves are refused.
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.otSession).toBeDefined();

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.otSession).toBeUndefined();
    // A closed session's revision is kept, and solo editing works again from the new rev.
    const saved = await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 2,
      content: doc("one", "typed in OT", "solo again"),
    });
    expect(saved.rev).toBe(3);
  });

  // See docs/features/docs-bank.md: the job reads the raw database, by ids clients mint.
  it("never reads or writes rows of another workspace or kind that hold the doc's id", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = newLogicalId();
    const otherWorkspaceId = newLogicalId();
    const planted = await x.t.run(async (ctx) => {
      const actor = { kind: "member", id: newLogicalId() } as const;
      const contentJson = JSON.stringify(doc("theirs"));
      const body = {
        rootId: docId,
        rev: 7,
        headRev: 1,
        schemaVersion: 1 as const,
        contentJson,
        updatedAt: 1,
        updatedBy: actor,
      };
      const ids = [
        await ctx.db.insert("bodies", {
          ...body,
          id: newLogicalId(),
          workspaceId: otherWorkspaceId,
          rootKind: "doc",
        }),
        await ctx.db.insert("bodies", {
          ...body,
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "issue",
        }),
      ];
      const revisions = [];
      for (let rev = 1; rev <= MAX_DOC_REVISIONS; rev += 1) {
        revisions.push(
          await ctx.db.insert("docRevisions", {
            id: newLogicalId(),
            workspaceId: otherWorkspaceId,
            rootKind: "doc",
            rootId: docId,
            epoch: 9,
            rev,
            bodyRev: 1,
            contentHash: "theirs",
            author: actor,
            source: "ot_snapshot",
            createdAt: Date.now(),
          }),
        );
      }
      return { bodies: ids, revisions };
    });
    const theirs = () =>
      x.t.run(async (ctx) => ({
        bodies: await Promise.all(planted.bodies.map((id) => ctx.db.get(id))),
        revisions: await Promise.all(planted.revisions.map((id) => ctx.db.get(id))),
      }));
    const before = await theirs();

    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: x.scopeA,
      title: "Spec",
    });
    const { otEpoch, baseBodyRev } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId,
    });
    expect(baseBodyRev).toBe(0);
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc(""), "ours"),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await theirs()).toEqual(before);
    const saved = await x.body(x.alice, docId);
    expect(saved?.rev).toBe(1);
    expect(JSON.stringify(saved?.content)).toContain("ours");
    const own = await x.t.run(async (ctx) =>
      (await ctx.db.query("docRevisions").collect()).filter(
        (row) => row.workspaceId === x.s.workspaceId,
      ),
    );
    expect(own.map((row) => row.bodyRev)).toEqual([1]);
  });

  it("keeps materializing while people type, and a heartbeat keeps an idle session open", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    let json: unknown = doc("one");
    let version = 1;
    for (let i = 0; i < 4; i += 1) {
      const steps = appendParagraph(json, `line ${i}`);
      await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps,
      });
      version += steps.length;
      json = doc("one", ...Array.from({ length: i + 1 }, (_, n) => `line ${n}`));
      await vi.advanceTimersByTimeAsync(5_000);
      await x.t.finishInProgressScheduledFunctions();
    }
    // Several writes while typing never stopped, not one stale body until the end.
    expect((await x.body(x.alice, docId))?.rev).toBeGreaterThan(2);
    // 4 x 5 s of typing, then 100 s of silence with a heartbeat every 30 s: still open.
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      await x.alice.mutation(api.docsPresence.heartbeat, {
        ...x.w,
        docId,
        sessionId: "session-aaaa1",
      });
      await x.t.finishInProgressScheduledFunctions();
    }
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.otSession).toBeDefined();
  });

  it("closes a session whose OT state cannot be applied instead of failing forever", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    // Valid JSON for the schema, but a position that does not exist in the document.
    const bad = JSON.stringify({
      stepType: "replace",
      from: 9_000,
      to: 9_000,
      slice: { content: [{ type: "text", text: "x" }] },
    });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: [bad],
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    errors.mockRestore();
    // The session is closed and the last good body is kept: solo saves work again.
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.otSession).toBeUndefined();
    expect((await x.body(x.alice, docId))?.rev).toBe(1);
    const saved = await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 1,
      content: doc("recovered"),
    });
    expect(saved.rev).toBe(2);
  });
});

describe("mergeIncoming: three-way merge over a live session", () => {
  it("merges a disjoint incoming edit with what editors typed, as a minimal block replacement", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "alpha");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 1,
      content: doc("alpha", "beta"),
    });
    const { otEpoch, baseBodyRev } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId,
    });
    expect(baseBodyRev).toBe(2);
    // Editors append a third paragraph in OT.
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("alpha", "beta"), "gamma"),
    });
    // An incoming write based on rev 2 edited the first paragraph.
    const merged = await x.bob.mutation(api.docsCollab.mergeIncoming, {
      ...x.w,
      docId,
      baseBodyRev: 2,
      content: doc("ALPHA", "beta"),
    });
    expect(merged.content).toEqual(doc("ALPHA", "beta", "gamma"));
    // The editors see the merge as ordinary steps on top of version 2.
    const steps = await x.alice.query(api.docsCollab.getSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 2,
    });
    expect(steps.steps.length).toBeGreaterThan(0);
  });

  it("prefers the base the caller supplies over the kept body revision", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "alpha");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const edit = new Transform(Node.fromJSON(editorSchema, doc("alpha")));
    edit.replaceWith(1, 6, editorSchema.text("ALICE"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(edit),
    });
    // Bob resolved against the live text, which `bodies` (rev 1) has not caught up with.
    const merged = await x.bob.mutation(api.docsCollab.mergeIncoming, {
      ...x.w,
      docId,
      baseBodyRev: 1,
      baseContent: doc("ALICE"),
      content: doc("ALICE and BOB"),
    });
    expect(merged.content).toEqual(doc("ALICE and BOB"));
  });

  /** A live doc where an editor typed a paragraph whose mention still carries a name. */
  async function liveMention(x: Awaited<ReturnType<typeof setup>>) {
    const docId = await x.create(x.alice, x.scopeA, "alpha");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const named = {
      type: "paragraph",
      content: [{ ...mentionTextNode(x.s.bob.memberId), text: "@Private Person" }],
    };
    const tr = new Transform(Node.fromJSON(editorSchema, doc("alpha")));
    tr.insert(tr.doc.content.size, editorSchema.nodeFromJSON(named));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(tr),
    });
    const [alpha] = doc("alpha").content;
    const read = { type: "doc", content: [alpha, named] };
    const withFirst = (text: string, ...rest: unknown[]) => ({
      type: "doc",
      content: [...doc(text).content, ...rest],
    });
    const version = () => x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch });
    const merge = (baseContent: unknown, content: unknown) =>
      x.bob.mutation(api.docsCollab.mergeIncoming, {
        ...x.w,
        docId,
        baseBodyRev: 1,
        baseContent,
        content,
      });
    return { docId, otEpoch, named, read, withFirst, version, merge };
  }

  it("leaves a named mention it did not touch as the editors have it, with one step", async () => {
    const x = await setup();
    const live = await liveMention(x);
    const before = await live.version();
    const merged = await live.merge(live.read, live.withFirst("ALPHA", live.named));
    expect(JSON.stringify(merged.content)).toContain("@Private Person");
    expect(await live.version()).toBe(before! + 1);
    // Writing what is already there moves nothing, the label included.
    await live.merge(merged.content, merged.content);
    expect(await live.version()).toBe(before! + 1);
  });

  it("merges when an editor changes a named mention block the incoming write only carries", async () => {
    const x = await setup();
    const live = await liveMention(x);
    const tr = new Transform(Node.fromJSON(editorSchema, live.read));
    tr.insert(tr.doc.content.size - 1, editorSchema.text(" ping"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: live.docId,
      otEpoch: live.otEpoch,
      version: 2,
      clientId: "a",
      steps: stepsOf(tr),
    });
    const merged = await live.merge(live.read, live.withFirst("ALPHA", live.named));
    const text = JSON.stringify(merged.content);
    expect(text).toContain("ALPHA");
    expect(text).toContain(" ping");
    expect(text).toContain("@Private Person");
  });

  it("merges a second write that edits the mention block of the first answer's neutral text", async () => {
    const x = await setup();
    const live = await liveMention(x);
    const first = await live.merge(
      neutralizeMentionLabels(live.read),
      neutralizeMentionLabels(live.withFirst("ALPHA", live.named)),
    );
    const base = neutralizeMentionLabels(first.content) as { content: { content: unknown[] }[] };
    const next = structuredClone(base);
    next.content[1]!.content.push({ type: "text", text: " please review" });
    const second = await live.merge(base, next);
    expect(JSON.stringify(second.content)).toContain(" please review");
    expect(JSON.stringify(second.content)).toContain("ALPHA");
  });

  it("returns MERGE_CONFLICT and writes nothing when both sides changed the same block", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "alpha");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const edit = new Transform(Node.fromJSON(editorSchema, doc("alpha")));
    edit.replaceWith(1, 6, editorSchema.text("ALICE"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(edit),
    });
    const before = await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch });
    const error = await errorOf(() =>
      x.bob.mutation(api.docsCollab.mergeIncoming, {
        ...x.w,
        docId,
        baseBodyRev: 1,
        content: doc("BOB"),
      }),
    );
    expect(error).toMatchObject({ code: "CONFLICT", reason: "MERGE_CONFLICT" });
    expect(await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })).toBe(
      before,
    );
  });

  it("answers OT_INACTIVE when no session is live and BASE_UNAVAILABLE for a base that is gone", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 1,
          content: doc("x"),
        }),
      ),
    ).toMatchObject({ reason: "OT_INACTIVE" });
    await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 99,
          content: doc("x"),
        }),
      ),
    ).toMatchObject({ reason: "BASE_UNAVAILABLE" });
  });
});

describe("Publish over a live session", () => {
  it("flushes the OT state into the body before the new epoch starts", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Draft",
    });
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: doc("draft"),
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("draft"), "typed in a second tab"),
    });
    const published = await x.alice.mutation(api.docs.publishDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: x.scopeA,
    });
    expect(published.otEpoch).toBeGreaterThan(otEpoch);
    const view = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(view?.otSession).toBeUndefined();
    expect(JSON.stringify((await x.body(x.alice, docId))?.content)).toContain(
      "typed in a second tab",
    );
  });
});

describe("presence (AC13)", () => {
  it("counts sessions, folds tabs per member and takes the userId from the verified member", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const beat = (who: typeof alice, sessionId: string) =>
      who.mutation(api.docsPresence.heartbeat, { ...x.w, docId, sessionId });
    const alice = x.alice;
    await beat(x.alice, "session-aaaa1");
    expect(await x.alice.query(api.docsPresence.list, { ...x.w, docId })).toEqual({
      sessions: 1,
      members: [x.s.alice.memberId],
    });
    // A second tab of the same member is a second editor; Bob is a third member.
    await beat(x.alice, "session-aaaa2");
    await beat(x.bob, "session-bbbb1");
    const listed = await x.bob.query(api.docsPresence.list, { ...x.w, docId });
    expect(listed.sessions).toBe(3);
    expect([...listed.members].sort()).toEqual([x.s.alice.memberId, x.s.bob.memberId].sort());
  });

  it("refuses a read-only member and a bad session id", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const carol = x.t.withIdentity(x.s.carol.identity);
    expect(
      await errorOf(() =>
        carol.mutation(api.docsPresence.heartbeat, { ...x.w, docId, sessionId: "session-cccc1" }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsPresence.heartbeat, { ...x.w, docId, sessionId: "a:b" }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
  });

  it("drops a tab on the guarded leave", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const result = await x.alice.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-aaaa1",
    });
    await x.alice.mutation(api.docsPresence.leave, { ...x.w, sessionToken: result.sessionToken });
    expect((await x.alice.query(api.docsPresence.list, { ...x.w, docId })).sessions).toBe(0);
  });

  it("keeps leave token-only and lets a stale token never drop a reconnected session", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const first = await x.alice.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-aaaa1",
    });
    await x.alice.mutation(api.docsPresence.leave, { ...x.w, sessionToken: first.sessionToken });
    expect((await x.alice.query(api.docsPresence.list, { ...x.w, docId })).sessions).toBe(0);
    const second = await x.alice.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-aaaa1",
    });
    expect(second.sessionToken).not.toBe(first.sessionToken);
    // Replaying the old token (or a stranger's) cannot disconnect the reconnected session.
    await x.alice.mutation(api.docsPresence.leave, { ...x.w, sessionToken: first.sessionToken });
    await x.bob.mutation(api.docsPresence.leave, { ...x.w, sessionToken: first.sessionToken });
    expect(await x.alice.query(api.docsPresence.list, { ...x.w, docId })).toEqual({
      sessions: 1,
      members: [x.s.alice.memberId],
    });
  });

  it("boundedly prunes explicitly offline room entries without touching online users", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const roomId = `${x.w.workspaceId}:${docId}`;
    const sessionIds = Array.from(
      { length: 12 },
      (_, index) => `session-off${String(index).padStart(2, "0")}`,
    );
    const tokens: string[] = [];
    for (const sessionId of sessionIds) {
      const result = await x.alice.mutation(api.docsPresence.heartbeat, {
        ...x.w,
        docId,
        sessionId,
      });
      tokens.push(result.sessionToken);
    }
    await x.alice.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-live1",
    });
    for (const sessionToken of tokens) {
      await x.alice.mutation(api.docsPresence.leave, { ...x.w, sessionToken });
    }
    const room = (t: typeof x.t) =>
      t.query(components.presence.public.listRoom, { roomId, limit: 100 });
    const before = await room(x.t);
    expect(before.filter((entry) => !entry.online)).toHaveLength(12);
    expect(before.filter((entry) => entry.online)).toHaveLength(1);

    await x.bob.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-bobb1",
    });
    const once = await room(x.t);
    expect(once.filter((entry) => !entry.online)).toHaveLength(2);
    expect(
      once
        .filter((entry) => entry.online)
        .map((entry) => entry.userId)
        .sort(),
    ).toEqual([`${x.s.alice.memberId}:session-live1`, `${x.s.bob.memberId}:session-bobb1`].sort());
    expect(await x.alice.query(api.docsPresence.list, { ...x.w, docId })).toEqual({
      sessions: 2,
      members: [x.s.alice.memberId, x.s.bob.memberId].sort(),
    });

    await x.bob.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId,
      sessionId: "session-bobb1",
    });
    const twice = await room(x.t);
    expect(twice.filter((entry) => !entry.online)).toHaveLength(0);
    expect(twice.filter((entry) => entry.online)).toHaveLength(2);
  });
});

describe("review hardening of layer 7.4", () => {
  it("reads a log of more than 100 delta rows in full and compacts it with a snapshot", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    let version = 1;
    let json: unknown = doc("one");
    const lines: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const steps = appendParagraph(json, `line ${i}`);
      const result = await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps,
      });
      expect(result.status).toBe("synced");
      version += steps.length;
      lines.push(`line ${i}`);
      json = doc("one", ...lines);
    }
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    // The 105th delta is past the component's 100-row page: it must still reach `bodies`.
    expect(JSON.stringify((await x.body(x.alice, docId))?.content)).toContain("line 104");
    const snapshot = await x.alice.query(api.docsCollab.getSnapshot, { ...x.w, docId, otEpoch });
    expect(snapshot.version).toBeGreaterThan(1);
  });

  it("compacts the log with the replayed document, so offsets after a mention survive", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "seed");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const args = { ...x.w, docId, otEpoch };

    const { nodes, marks } = editorSchema;
    const link = (memberId: string) =>
      marks.link.create({ href: `https://mention.rumik.invalid/v1/member/${memberId}` });
    // What an uninterrupted replay of the log holds: the client's own document.
    let local = Node.fromJSON(editorSchema, doc("seed"));
    let version = 1;
    const submit = async (edit: (tr: Transform) => void) => {
      const tr = new Transform(local);
      edit(tr);
      const steps = stepsOf(tr);
      const result = await x.alice.mutation(api.docsCollab.submitSteps, {
        ...args,
        version,
        clientId: "a",
        steps,
      });
      expect(result.status).toBe("synced");
      version += steps.length;
      local = tr.doc;
    };
    const appendBlock = (content: Node[]) =>
      submit((tr) => tr.insert(tr.doc.content.size, nodes.paragraph.create(null, content)));

    // Short, long and split-mark labels: each is a different length from `@member`.
    await appendBlock([editorSchema.text("@Al", [link("m_al")]), editorSchema.text(" hi")]);
    await appendBlock([
      editorSchema.text("@Alexander", [link("m_alex")]),
      editorSchema.text(" hi"),
    ]);
    await appendBlock([
      editorSchema.text("@Ale", [link("m_split"), marks.bold.create()]),
      editorSchema.text("xandra", [link("m_split")]),
      editorSchema.text(" hi"),
    ]);
    await appendBlock([editorSchema.text("@Ana", [link("m_ana")]), editorSchema.text(" abcde")]);
    for (let i = 0; i < 100; i += 1) await appendBlock([editorSchema.text(`line ${i}`)]);

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();

    // The compacted snapshot is the replayed document itself, names and split marks included.
    const snapshot = await x.alice.query(api.docsCollab.getSnapshot, args);
    expect(snapshot.version).toBe(version);
    expect(JSON.parse(snapshot.content!)).toEqual(local.toJSON());

    // A positional edit after the `@Ana` mention, on top of the compacted snapshot.
    let end = -1;
    local.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent === "@Ana abcde") {
        end = pos + node.nodeSize - 1;
      }
    });
    expect(end).toBeGreaterThan(0);
    await submit((tr) => tr.insert(end, editorSchema.text("!")));
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();

    // What is persisted stays neutral, with the text exactly where it was typed.
    const body = await x.body(x.alice, docId);
    const paragraphsOf = (json: unknown) =>
      Node.fromJSON(editorSchema, json)
        .content.content.slice(1, 5)
        .map((node) => node.textContent);
    const neutral = ["@member hi", "@member hi", "@member hi", "@member abcde!"];
    expect(paragraphsOf(body?.content)).toEqual(neutral);

    // The session's end keeps a revision: neutral too.
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const revisions = await x.t.run((ctx) => ctx.db.query("docRevisionBodies").collect());
    const stored = revisions.map((revision) => revision.contentJson);
    expect(stored.length).toBeGreaterThan(1);
    for (const contentJson of stored) expect(contentJson).not.toMatch(/@(Al|Ana)/);
    expect(paragraphsOf(JSON.parse(stored.at(-1)!))).toEqual(neutral);
  });

  it("skips a compaction over the document limit without rolling the run back", async () => {
    vi.useFakeTimers();
    const x = await setup(convexTest({ schema, modules, transactionLimits: true }));
    const docId = await x.create(x.alice, x.scopeA, "seed");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const args = { ...x.w, docId, otEpoch };

    const { nodes, marks } = editorSchema;
    const href = "https://mention.rumik.invalid/v1/member/m_long";
    const label = `@${"a".repeat(11_000)}`;
    let local = Node.fromJSON(editorSchema, doc("seed"));
    let version = 1;
    for (let i = 0; i < 100; i += 1) {
      const tr = new Transform(local);
      tr.insert(
        local.content.size,
        nodes.paragraph.create(null, editorSchema.text(label, [marks.link.create({ href })])),
      );
      const result = await x.alice.mutation(api.docsCollab.submitSteps, {
        ...args,
        version,
        clientId: "a",
        steps: stepsOf(tr),
      });
      expect(result.status).toBe("synced");
      version += tr.steps.length;
      local = tr.doc;
    }
    expect(JSON.stringify(local.toJSON()).length).toBeGreaterThan(1 << 20);

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();

    // The run committed: the neutral body is written and no snapshot replaced the seed.
    const body = await x.body(x.alice, docId);
    expect(body?.rev).toBe(2);
    expect(JSON.stringify(body?.content).length).toBeLessThan(524_288);
    expect((await x.alice.query(api.docsCollab.getSnapshot, args)).version).toBe(1);

    // And it scheduled the next one, which picks up what is typed afterwards.
    const tr = new Transform(local);
    tr.insert(local.content.size, nodes.paragraph.create(null, editorSchema.text("after")));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...args,
      version,
      clientId: "a",
      steps: stepsOf(tr),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.body(x.alice, docId))?.rev).toBe(3);
  });

  it("refuses a step or snapshot version that is not one of the session's", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const args = { ...x.w, docId, otEpoch };
    const steps = appendParagraph(doc("one"), "x");
    for (const version of [999, 0, 1.5, -1]) {
      expect(
        await errorOf(() =>
          x.alice.mutation(api.docsCollab.submitSteps, { ...args, version, clientId: "a", steps }),
        ),
      ).toMatchObject({ code: "VALIDATION", field: "version" });
    }
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSteps, {
          ...args,
          version: 1,
          clientId: "c".repeat(200),
          steps,
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", field: "clientId" });
    for (const version of [1, 5, 999]) {
      expect(
        await errorOf(() =>
          x.alice.mutation(api.docsCollab.submitSnapshot, {
            ...args,
            version,
            content: JSON.stringify(doc("forged")),
          }),
        ),
      ).toMatchObject({ code: "VALIDATION", field: "version" });
    }
  });

  it("does not touch a newer session when a publish is replayed", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Draft",
    });
    const operationId = newLogicalId();
    const publish = () =>
      x.alice.mutation(api.docs.publishDoc, { ...x.w, operationId, docId, toScopeKey: x.scopeA });
    await publish();
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await publish();
    const view = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(view?.otSession?.epoch).toBe(otEpoch);
    // The session's OT state is still there.
    expect(await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })).toBe(1);
  });

  it("keeps a closing revision of what earlier runs already wrote, and does not bump the row while idle", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "typed"),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const before = await x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await x.t.finishInProgressScheduledFunctions();
    const idle = await x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
    // An idle tick schedules the next run but leaves the doc row alone.
    expect(idle?._creationTime).toBe(before?._creationTime);
    expect(idle?.otSession?.materializedVersion).toBe(before?.otSession?.materializedVersion);

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const current = await x.body(x.alice, docId);
    const revisions = await x.t.run((ctx) =>
      ctx.db
        .query("docRevisions")
        .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", docId))
        .collect(),
    );
    expect(revisions.some((revision) => revision.bodyRev === current?.rev)).toBe(true);
  });

  it("merges over a base the caller supplies when the body revision is no longer kept", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "typed"),
    });
    const merged = await x.bob.mutation(api.docsCollab.mergeIncoming, {
      ...x.w,
      docId,
      baseBodyRev: 99,
      baseContent: doc("one"),
      content: doc("one offline"),
    });
    expect(JSON.stringify(merged.content)).toContain("typed");
    expect(JSON.stringify(merged.content)).toContain("one offline");
    expect(
      await errorOf(() =>
        x.bob.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: -1,
          content: doc("x"),
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
    expect(
      await errorOf(() =>
        x.bob.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 1,
          content: { type: "nope" },
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", field: "content" });
  });

  it("closes the session of an archived doc on the next run", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "last words"),
    });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.w, operationId: newLogicalId(), docId });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const row = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(row?.otSession).toBeUndefined();
    expect(JSON.stringify((await x.body(x.alice, docId))?.content)).toContain("last words");
  });

  it("does not make an idle tab the author, and scopes the presence session id", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const other = await x.create(x.bob, x.scopeA, "two");
    await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await vi.advanceTimersByTimeAsync(25_000);
    await x.bob.mutation(api.docsPresence.heartbeat, { ...x.w, docId, sessionId: "session-same1" });
    // The same client-chosen id in another doc and by another member must not collide.
    await x.alice.mutation(api.docsPresence.heartbeat, {
      ...x.w,
      docId: other,
      sessionId: "session-same1",
    });
    const row = await x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
    expect(row?.otSession?.lastEditorId).toBe(x.s.alice.memberId);
    expect(row?.otSession?.activeUntil).toBeGreaterThan(Date.now() + 50_000);
  });
});

describe("review hardening of the docs bank backend", () => {
  /** Submits `count` one-step appends on top of `json`; returns the version and content reached. */
  async function fill(
    x: Awaited<ReturnType<typeof setup>>,
    docId: string,
    otEpoch: number,
    start: { version: number; lines: string[] },
    count: number,
  ) {
    let { version } = start;
    const lines = [...start.lines];
    for (let i = 0; i < count; i += 1) {
      const text = `line ${lines.length}`;
      const steps = appendParagraph(doc("one", ...lines), text);
      const result = await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps,
      });
      expect(result.status).toBe("synced");
      version += steps.length;
      lines.push(text);
    }
    return { version, lines };
  }

  const docRow = (x: Awaited<ReturnType<typeof setup>>, docId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );

  it("refuses a snapshot whose content or version the server's own replay does not confirm", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    // One submit of two steps: the log goes from version 1 to 3 in a single delta.
    const tr = new Transform(Node.fromJSON(editorSchema, doc("one")));
    tr.insert(
      tr.doc.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text("two")),
    );
    tr.insert(
      tr.doc.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text("three")),
    );
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(tr),
    });
    const args = { ...x.w, docId, otEpoch };
    const snapshotBefore = await x.alice.query(api.docsCollab.getSnapshot, args);
    const stateBefore = await x.alice.query(api.docsCollab.getSteps, { ...args, version: 1 });

    // A forged document at a real version.
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSnapshot, {
          ...args,
          version: 3,
          content: JSON.stringify(doc("one", "two", "forged")),
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", field: "content" });
    // The final content filed under the version in the middle of that delta.
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSnapshot, {
          ...args,
          version: 2,
          content: JSON.stringify(doc("one", "two", "three")),
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", field: "content" });
    // A document that is no document at all.
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSnapshot, {
          ...args,
          version: 3,
          content: JSON.stringify({ type: "nope" }),
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    // None of that touched the OT state.
    expect(await x.alice.query(api.docsCollab.getSnapshot, args)).toEqual(snapshotBefore);
    expect(await x.alice.query(api.docsCollab.getSteps, { ...args, version: 1 })).toEqual(
      stateBefore,
    );

    // What the replay confirms is accepted, and it becomes the snapshot editors load.
    await x.alice.mutation(api.docsCollab.submitSnapshot, {
      ...args,
      version: 3,
      content: JSON.stringify(doc("one", "two", "three")),
    });
    const accepted = await x.alice.query(api.docsCollab.getSnapshot, args);
    expect(accepted).toMatchObject({ version: 3 });
    expect(JSON.parse(accepted.content as string)).toEqual(doc("one", "two", "three"));
  });

  it("merges over a log of more than 100 delta rows: nothing past the first page is lost or missed", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await fill(x, docId, otEpoch, { version: 1, lines: [] }, 105);
    const merged = await x.bob.mutation(api.docsCollab.mergeIncoming, {
      ...x.w,
      docId,
      baseBodyRev: 1,
      content: doc("ONE"),
    });
    const text = JSON.stringify(merged.content);
    expect(text).toContain("ONE");
    expect(text).toContain("line 0");
    expect(text).toContain("line 104");
    // The merge went in as steps on top of the whole log, so every editor receives it.
    const latest = await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch });
    expect(latest).toBeGreaterThan(106);
  });

  it("detects a conflict with an edit that sits past the first 100 delta rows", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const reached = await fill(x, docId, otEpoch, { version: 1, lines: [] }, 105);
    // The 106th delta rewrites the first paragraph.
    const edit = new Transform(Node.fromJSON(editorSchema, doc("one", ...reached.lines)));
    edit.replaceWith(1, 4, editorSchema.text("ALICE"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: reached.version,
      clientId: "a",
      steps: stepsOf(edit),
    });
    const before = await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch });
    expect(
      await errorOf(() =>
        x.bob.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 1,
          content: doc("BOB"),
        }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "MERGE_CONFLICT" });
    expect(await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })).toBe(
      before,
    );
  });

  it("refuses a base the caller supplies when it is not a document or is over the size cap", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const merge = (baseContent: unknown) =>
      errorOf(() =>
        x.bob.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 99,
          baseContent,
          content: doc("one offline"),
        }),
      );
    expect(await merge({ type: "nope" })).toMatchObject({
      code: "VALIDATION",
      field: "baseContent",
    });
    expect(await merge({ type: "doc", content: [{ type: "text", text: "loose" }] })).toMatchObject({
      code: "VALIDATION",
      field: "baseContent",
    });
    expect(await merge(doc("x".repeat(524_289)))).toMatchObject({
      code: "VALIDATION",
      field: "baseContent",
    });
  });

  it("refuses to publish a live document over 512 KiB and leaves the session and its state alone", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Draft",
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const seeded = await x.alice.query(api.docsCollab.getSnapshot, { ...x.w, docId, otEpoch });
    let json: unknown = JSON.parse(seeded.content as string);
    let version = 1;
    // Ten 60 KB paragraphs: each submit is within the per-step cap, the sum is over the body cap.
    for (let i = 0; i < 10; i += 1) {
      const node = Node.fromJSON(editorSchema, json);
      const tr = new Transform(node);
      tr.insert(
        node.content.size,
        editorSchema.nodes.paragraph.create(null, editorSchema.text("x".repeat(60_000))),
      );
      const result = await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps: stepsOf(tr),
      });
      expect(result.status).toBe("synced");
      version += tr.steps.length;
      json = tr.doc.toJSON();
    }
    const stepsBefore = await x.alice.query(api.docsCollab.getSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
    });
    const failure = await errorOf(() =>
      x.alice.mutation(api.docs.publishDoc, {
        ...x.w,
        operationId: newLogicalId(),
        docId,
        toScopeKey: x.scopeA,
      }),
    );
    expect(failure).toMatchObject({ code: "VALIDATION", field: "content" });
    const row = await docRow(x, docId);
    expect(row?.otSession?.epoch).toBe(otEpoch);
    expect(row?.otEpoch).toBe(otEpoch);
    expect(row?.scopeKey).toBe(`user:${x.s.alice.memberId}`);
    expect(
      await x.alice.query(api.docsCollab.getSteps, { ...x.w, docId, otEpoch, version: 1 }),
    ).toEqual(stepsBefore);
  });

  it("refuses to publish a session whose log cannot be applied, and the session stays open", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Draft",
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    // A step that parses but does not apply: it replaces a range far past the end of the document.
    const bad = JSON.stringify({
      stepType: "replace",
      from: 900,
      to: 901,
      slice: { content: [{ type: "paragraph" }] },
    });
    await x.t.run((ctx) =>
      ctx.runMutation(components.prosemirrorSync.lib.submitSteps, {
        id: `${docId}:${otEpoch}`,
        version: 1,
        clientId: "x",
        steps: [bad],
      }),
    );
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docs.publishDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId,
          toScopeKey: x.scopeA,
        }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_UNREADABLE" });
    expect((await docRow(x, docId))?.otSession?.epoch).toBe(otEpoch);
  });

  it("leaves a single publish revision after publishing over a live session", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Draft",
    });
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: doc("draft"),
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("draft"), "typed"),
    });
    await x.alice.mutation(api.docs.publishDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: x.scopeA,
    });
    const revisions = await x.t.run((ctx) =>
      ctx.db
        .query("docRevisions")
        .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", docId))
        .collect(),
    );
    expect(revisions.map((revision) => revision.source)).toEqual(["publish"]);
  });

  it("flushes and closes a live session when the doc moves to another team", async () => {
    const x = await setup();
    const docId = await x.create(x.bob, x.scopeA, "one");
    const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "b",
      steps: appendParagraph(doc("one"), "typed before the move"),
    });
    const scopeB = `team:${x.s.teamB}`;
    await x.bob.mutation(api.docs.moveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: scopeB,
    });
    const row = await docRow(x, docId);
    expect(row?.scopeKey).toBe(scopeB);
    expect(row?.otSession).toBeUndefined();
    expect(row?.otEpoch).toBeGreaterThan(otEpoch);
    // What editors typed reached the body, and the old epoch answers nothing.
    expect(JSON.stringify((await x.body(x.bob, docId))?.content)).toContain(
      "typed before the move",
    );
    expect(
      await errorOf(() => x.bob.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
  });

  it("neutralizes a typed mention name when a move flushes the live session", async () => {
    const x = await setup();
    const docId = await x.create(x.bob, x.scopeA, "one");
    const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const node = Node.fromJSON(editorSchema, doc("one"));
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(
        null,
        editorSchema.text("@Secret Name", [
          editorSchema.marks.link.create({
            href: "https://mention.rumik.invalid/v1/member/m_secret",
          }),
        ]),
      ),
    );
    await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "b",
      steps: stepsOf(tr),
    });
    await x.bob.mutation(api.docs.moveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: `team:${x.s.teamB}`,
    });
    const stored = JSON.stringify((await x.body(x.bob, docId))?.content);
    expect(stored).not.toContain("Secret Name");
    expect(stored).toContain("m_secret");
  });

  it("keeps a solo move working: no session, nothing to flush", async () => {
    const x = await setup();
    const docId = await x.create(x.bob, x.scopeA, "one");
    await x.bob.mutation(api.docs.moveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: `team:${x.s.teamB}`,
    });
    const row = await docRow(x, docId);
    expect(row?.scopeKey).toBe(`team:${x.s.teamB}`);
    expect(row?.otSession).toBeUndefined();
  });

  it("refuses an agent-shaped caller at requireMember", () => {
    const agent = { actor: { kind: "agent", id: "agent-1" } } as unknown as Access;
    const member = { actor: { kind: "member", id: "m-1" } } as unknown as Access;
    expect(() => requireMember(agent)).toThrow();
    expect(() => requireMember(member)).not.toThrow();
    try {
      requireMember(agent);
    } catch (error) {
      expect((error as { data?: unknown }).data).toMatchObject({
        code: "FORBIDDEN",
        reason: "agent",
      });
    }
  });
});

describe("oversized OT session parking, waking and recovery", () => {
  const docRow = (x: Awaited<ReturnType<typeof setup>>, docId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );

  const pendingMaterializeJobs = (x: Awaited<ReturnType<typeof setup>>) =>
    x.t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      return jobs.filter(
        (job) => job.name.includes("materializeOt") && job.state.kind === "pending",
      );
    });

  /** Grows `docId`'s live OT session past the 512 KiB body cap and returns `{ otEpoch, version, json }`. */
  async function growPastCap(
    x: Awaited<ReturnType<typeof setup>>,
    who: Awaited<ReturnType<typeof setup>>["alice"],
    docId: string,
    seedText = "seed",
  ) {
    const { otEpoch, baseBodyRev } = await who.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    let json: unknown = doc(seedText);
    let version = 1;
    for (let i = 0; i < 9; i += 1) {
      const node = Node.fromJSON(editorSchema, json);
      const tr = new Transform(node);
      tr.insert(
        node.content.size,
        editorSchema.nodes.paragraph.create(null, editorSchema.text(`${i}:` + "x".repeat(60_000))),
      );
      const result = await who.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps: stepsOf(tr),
      });
      expect(result.status).toBe("synced");
      version += tr.steps.length;
      json = tr.doc.toJSON();
    }
    return { otEpoch, baseBodyRev, version, json };
  }

  /** Submits a step that shrinks `json` back down to a single short paragraph. */
  async function shrinkTo(
    x: Awaited<ReturnType<typeof setup>>,
    who: Awaited<ReturnType<typeof setup>>["alice"],
    docId: string,
    otEpoch: number,
    version: number,
    json: unknown,
    replacementText: string,
  ) {
    const node = Node.fromJSON(editorSchema, json);
    const tr = new Transform(node);
    tr.replaceWith(
      0,
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text(replacementText)),
    );
    const result = await who.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version,
      clientId: "a",
      steps: stepsOf(tr),
    });
    expect(result.status).toBe("synced");
    return { version: version + tr.steps.length, json: tr.doc.toJSON() };
  }

  it("parks an expired oversized session without a scheduled job, wakes with full text on enterOt, clears oversized when shrunk, and closes normally", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "seed");
    const { otEpoch, baseBodyRev, version, json } = await growPastCap(x, x.alice, docId);

    // First tick while still active: marks `oversized: true` and leaves `bodies` untouched.
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const activeView = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(activeView?.otSession).toMatchObject({ epoch: otEpoch, oversized: true });
    expect(activeView?.otSession).not.toHaveProperty("materializeJobId");
    expect((await x.body(x.alice, docId))?.rev).toBe(1);

    // Let `activeUntil` pass: session parks (survives with `oversized: true`, no job scheduled).
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    const parkedRow = await docRow(x, docId);
    expect(parkedRow?.otSession).toMatchObject({ epoch: otEpoch, oversized: true });
    expect(parkedRow?.otSession?.materializeJobId).toBeUndefined();
    expect(await pendingMaterializeJobs(x)).toHaveLength(0);

    // A week later, Bob opens the doc: `enterOt` returns the same epoch with full text and wakes one job.
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000);
    const rejoined = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    expect(rejoined).toEqual({ otEpoch, baseBodyRev });
    const steps = await x.bob.query(api.docsCollab.getSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
    });
    expect(steps.version).toBe(version);
    expect(await pendingMaterializeJobs(x)).toHaveLength(1);
    expect((await docRow(x, docId))?.otSession?.materializeJobId).toBeDefined();

    // Shrinking back under 512 KiB materializes to `bodies` and clears `oversized`.
    await shrinkTo(x, x.bob, docId, otEpoch, version, json, "shrunk and saved");
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const afterShrinkBody = await x.body(x.bob, docId);
    expect(afterShrinkBody?.rev).toBe(2);
    expect(JSON.stringify(afterShrinkBody?.content)).toContain("shrunk and saved");
    const afterShrinkView = await x.bob.query(api.docs.getDoc, { ...x.w, docId });
    expect(afterShrinkView?.otSession?.oversized).toBeUndefined();

    // After inactivity, the session closes normally and prunes the OT epoch.
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await docRow(x, docId))?.otSession).toBeUndefined();
    expect(
      await errorOf(() => x.bob.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch })),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
  });

  it("schedules only one materializeOt job when two wakes hit a parked session", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "seed");
    const { otEpoch, version, json } = await growPastCap(x, x.alice, docId);

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await docRow(x, docId))?.otSession?.materializeJobId).toBeUndefined();
    expect(await pendingMaterializeJobs(x)).toHaveLength(0);

    // Two concurrent/back-to-back wakes (enterOt + enterOt + submitSteps) must schedule only one job.
    await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await shrinkTo(x, x.alice, docId, otEpoch, version, json, "trimmed");
    expect(await pendingMaterializeJobs(x)).toHaveLength(1);
  });

  it("wakes a parked session via mergeIncoming and schedules one job", async () => {
    vi.useFakeTimers();
    const x = await setup();
    // Seed a large base doc (~480 KiB) across 10 paragraphs, then grow past 512 KiB in OT.
    const baseParas = Array.from({ length: 10 }, (_, i) => `p${i}:` + "a".repeat(48_000));
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: x.scopeA,
      title: "Big Spec",
    });
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: doc(...baseParas),
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc(...baseParas), "extra:" + "b".repeat(55_000)),
    });

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await docRow(x, docId))?.otSession?.oversized).toBe(true);
    expect((await docRow(x, docId))?.otSession?.materializeJobId).toBeUndefined();
    expect(await pendingMaterializeJobs(x)).toHaveLength(0);

    // Offline edit deletes 3 original paragraphs -> merged doc keeps the extra paragraph and fits <= 512 KiB.
    await x.bob.mutation(api.docsCollab.mergeIncoming, {
      ...x.w,
      docId,
      baseBodyRev: 1,
      content: doc(...baseParas.slice(3)),
    });
    expect(await pendingMaterializeJobs(x)).toHaveLength(1);
    expect((await docRow(x, docId))?.otSession?.materializeJobId).toBeDefined();

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.body(x.bob, docId))?.rev).toBe(2);
    expect((await docRow(x, docId))?.otSession?.oversized).toBeUndefined();
  });

  it("archives a parked oversized session: wakes once, ends the session and keeps its OT state", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "seed");
    const { otEpoch, version } = await growPastCap(x, x.alice, docId);

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await docRow(x, docId))?.otSession?.oversized).toBe(true);
    expect((await docRow(x, docId))?.otSession?.materializeJobId).toBeUndefined();
    expect(await pendingMaterializeJobs(x)).toHaveLength(0);

    await x.alice.mutation(api.docs.archiveDoc, { ...x.w, operationId: newLogicalId(), docId });
    expect(await pendingMaterializeJobs(x)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const afterArchive = await docRow(x, docId);
    expect(afterArchive?.otSession).toBeUndefined();
    expect(await pendingMaterializeJobs(x)).toHaveLength(0);
    // Component OT state is preserved for recovery (not pruned).
    const keptVersion = await x.t.run((ctx) =>
      ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
        id: `${docId}:${otEpoch}`,
      }),
    );
    expect(keptVersion).toBe(version);
  });

  it("refuses moveDoc and publishDoc on a parked oversized session with nothing written and a message to make it smaller first", async () => {
    vi.useFakeTimers();
    const x = await setup();

    // 1. Move a parked oversized team doc
    const teamDocId = await x.create(x.bob, x.scopeA, "seed");
    const teamGrow = await growPastCap(x, x.bob, teamDocId);
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await docRow(x, teamDocId))?.otSession?.oversized).toBe(true);

    const moveFailure = await errorOf(() =>
      x.bob.mutation(api.docs.moveDoc, {
        ...x.w,
        operationId: newLogicalId(),
        docId: teamDocId,
        toScopeKey: `team:${x.s.teamB}`,
      }),
    );
    expect(moveFailure).toMatchObject({ code: "VALIDATION", field: "content" });
    expect(String(moveFailure?.message ?? "")).toMatch(/smaller/i);
    const teamRow = await docRow(x, teamDocId);
    expect(teamRow?.scopeKey).toBe(x.scopeA);
    expect(teamRow?.otSession).toMatchObject({ epoch: teamGrow.otEpoch, oversized: true });
    expect((await x.body(x.bob, teamDocId))?.rev).toBe(1);

    // 2. Publish a parked oversized private draft
    const draftId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId: draftId,
      scopeKey: `user:${x.s.alice.memberId}`,
      title: "Oversized Draft",
    });
    const draftGrow = await growPastCap(x, x.alice, draftId, "");
    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await docRow(x, draftId))?.otSession?.oversized).toBe(true);

    const publishFailure = await errorOf(() =>
      x.alice.mutation(api.docs.publishDoc, {
        ...x.w,
        operationId: newLogicalId(),
        docId: draftId,
        toScopeKey: x.scopeA,
      }),
    );
    expect(publishFailure).toMatchObject({ code: "VALIDATION", field: "content" });
    expect(String(publishFailure?.message ?? "")).toMatch(/smaller/i);
    const draftRow = await docRow(x, draftId);
    expect(draftRow?.scopeKey).toBe(`user:${x.s.alice.memberId}`);
    expect(draftRow?.otSession).toMatchObject({ epoch: draftGrow.otEpoch, oversized: true });
    expect(await x.body(x.alice, draftId)).toBeNull();
  });
});

// See docs/features/docs-bank.md, "A live session advances the scope head only with a revision".
describe("the scope head during a live session", () => {
  const headed = {
    type: "doc",
    content: ["Alpha", "Beta", "Gamma"].map((text) => ({
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text }],
    })),
  };

  type LiveOptions = { private?: boolean; published?: boolean; content?: typeof headed };

  async function live(options: LiveOptions = {}) {
    vi.useFakeTimers();
    const x = await setup();
    const mine = `user:${x.s.alice.memberId}`;
    const scopeKey = options.private === true ? mine : x.scopeA;
    const docId = await x.create(x.alice, options.published === true ? mine : scopeKey, "one");
    if (options.content !== undefined) {
      await x.alice.mutation(api.bodies.saveBody, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 1,
        content: options.content,
      });
    }
    if (options.published === true) {
      await x.alice.mutation(api.docs.publishDoc, {
        ...x.w,
        operationId: newLogicalId(),
        docId,
        toScopeKey: scopeKey,
      });
    }
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    let current: { type: string; content: unknown[] } = options.content ?? doc("one");
    let version = 1;
    const type = async (line: string) => {
      const steps = appendParagraph(current, line);
      await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId,
        otEpoch,
        version,
        clientId: "a",
        steps,
      });
      version += steps.length;
      current = { ...current, content: [...current.content, ...doc(line).content] };
    };
    const materialize = async () => {
      await vi.advanceTimersByTimeAsync(6_000);
      await x.t.finishInProgressScheduledFunctions();
    };
    const idle = async () => {
      await vi.advanceTimersByTimeAsync(70_000);
      await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    const pointers = () =>
      x.t.run(async (ctx) =>
        (
          await ctx.db
            .query("operations")
            .withIndex("by_ws_root", (q) =>
              q.eq("workspaceId", x.s.workspaceId).eq("rootId", docId),
            )
            .collect()
        ).filter((op) => op.entityKind === "body"),
      );
    const stored = () =>
      x.t.run((ctx) =>
        ctx.db
          .query("bodies")
          .withIndex("by_root", (q) => q.eq("rootId", docId))
          .first(),
      );
    const head = async (scope: string) =>
      (await x.alice.query(api.sync.syncHeads, x.w)).heads[scope]!;
    const session = async () =>
      (await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.otSession;
    const stayOpen = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += 6_000) {
        if (waited % 30_000 === 0) {
          await x.alice.mutation(api.docsPresence.heartbeat, {
            ...x.w,
            docId,
            sessionId: "session-aaaa1",
          });
        }
        await materialize();
      }
    };
    return {
      ...x,
      scopeKey,
      docId,
      type,
      materialize,
      idle,
      stayOpen,
      pointers,
      stored,
      head,
      session,
    };
  }

  it("does not advance while people type, until a revision is due", async () => {
    const x = await live();
    const pointersBefore = (await x.pointers()).length;
    const headBefore = await x.head(x.scopeA);
    const headRevBefore = (await x.stored())?.headRev;

    for (const line of ["two", "three", "four"]) {
      await x.type(line);
      await x.materialize();
    }
    expect((await x.stored())?.rev).toBe(4);
    expect((await x.stored())?.contentJson).toContain("four");
    expect(await x.pointers()).toHaveLength(pointersBefore);
    expect(await x.head(x.scopeA)).toBe(headBefore);
    expect((await x.stored())?.headRev).toBe(headRevBefore);

    vi.setSystemTime(Date.now() + 300_000);
    await x.type("five");
    await x.materialize();
    const after = await x.pointers();
    expect(after).toHaveLength(pointersBefore + 1);
    expect(await x.head(x.scopeA)).toBe(after.at(-1)?.seq);
    expect((await x.stored())?.headRev).toBe(after.at(-1)?.seq);
  });

  it("catches up when typing stops and the session stays open", async () => {
    const x = await live();
    const pointersBefore = (await x.pointers()).length;
    const headBefore = await x.head(x.scopeA);
    await x.type("the final text");
    await x.materialize();
    expect(await x.pointers()).toHaveLength(pointersBefore);

    await x.stayOpen(OT_REVISION_EVERY_MS);
    expect(await x.session()).toBeDefined();
    const after = await x.pointers();
    expect(after).toHaveLength(pointersBefore + 1);
    expect((await x.stored())?.headRev).toBe(after.at(-1)?.seq);
    expect(await x.head(x.scopeA)).toBe(after.at(-1)?.seq);
    expect(await x.head(x.scopeA)).toBeGreaterThan(headBefore);

    await x.stayOpen(2 * OT_REVISION_EVERY_MS);
    expect(await x.session()).toBeDefined();
    expect(await x.pointers()).toHaveLength(pointersBefore + 1);
  });

  it("logs at most one pointer per revision interval under stop-and-go typing", async () => {
    const x = await live();
    const pointersBefore = (await x.pointers()).length;
    for (let minute = 1; minute <= 20; minute += 1) {
      await x.type(`line ${minute}`);
      await x.stayOpen(60_000);
    }
    const logged = (await x.pointers()).length - pointersBefore;
    const elapsedIntervals = (20 * 66_000) / OT_REVISION_EVERY_MS;
    expect(logged).toBeGreaterThanOrEqual(3);
    expect(logged).toBeLessThanOrEqual(Math.floor(elapsedIntervals));
  });

  it("logs a pointer for the first body of a doc that was never saved", async () => {
    const x = await setup();
    vi.useFakeTimers();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: x.scopeA,
      title: "New",
    });
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph({ type: "doc", content: [{ type: "paragraph" }] }, "first"),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const body = await x.t.run((ctx) =>
      ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .first(),
    );
    const pointer = await x.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).find(
        (op) => op.rootId === docId && op.entityKind === "body",
      ),
    );
    expect(body?.contentJson).toContain("first");
    expect(pointer?.seq).toBe(body?.headRev);
  });

  type Live = Awaited<ReturnType<typeof live>>;

  const endings: {
    name: string;
    options?: LiveOptions;
    finalScope?: (x: Live) => string;
    end: (x: Live) => Promise<unknown>;
  }[] = [
    {
      name: "the last editor leaves and the session goes idle",
      end: async (x) => {
        const beat = await x.alice.mutation(api.docsPresence.heartbeat, {
          ...x.w,
          docId: x.docId,
          sessionId: "session-aaaa1",
        });
        await x.alice.mutation(api.docsPresence.leave, {
          ...x.w,
          sessionToken: beat.sessionToken,
        });
        await x.idle();
      },
    },
    {
      name: "the doc is archived",
      end: async (x) => {
        await x.alice.mutation(api.docs.archiveDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
        });
        await x.materialize();
      },
    },
    {
      name: "publish mode is turned on",
      end: (x) =>
        x.alice.mutation(api.docs.setDocEditMode, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
          mode: "publish",
        }),
    },
    {
      name: "the doc goes to the trash",
      end: (x) =>
        x.alice.mutation(api.docs.deleteDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
        }),
    },
    {
      name: "the doc moves to another scope",
      finalScope: () => "ws",
      end: (x) =>
        x.alice.mutation(api.docs.moveDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
          folderId: null,
          toScopeKey: "ws",
        }),
    },
    {
      name: "a private draft is published",
      options: { private: true },
      finalScope: (x) => x.scopeA,
      end: (x) =>
        x.alice.mutation(api.docs.publishDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
          toScopeKey: x.scopeA,
        }),
    },
    {
      name: "the publish is undone",
      options: { published: true },
      finalScope: (x) => `user:${x.s.alice.memberId}`,
      end: (x) =>
        x.alice.mutation(api.docs.undoPublish, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
        }),
    },
    {
      name: "its first sections are split off",
      options: { content: headed },
      end: async (x) => {
        const body = (await x.body(x.alice, x.docId))!;
        await x.alice.mutation(api.docs.splitDoc, {
          ...x.w,
          operationId: newLogicalId(),
          docId: x.docId,
          baseRev: body.rev,
          folderId: newLogicalId(),
          sections: splitSections(body.content)
            .slice(0, 2)
            .map((section) => ({
              from: section.from,
              to: section.to,
              heading: section.heading,
              docId: newLogicalId(),
              title: section.heading,
            })),
        });
      },
    },
  ];

  describe.each(endings)("when $name", (ending) => {
    it.each([
      { pending: "every step is already written", written: true },
      { pending: "the last steps are not written yet", written: false },
    ])("advances the head to the final text and $pending", async ({ written }) => {
      const x = await live(ending.options);
      await x.type("the final text");
      if (written) await x.materialize();
      const pointersBefore = (await x.pointers()).length;
      const headBefore = await x.head(x.scopeKey);

      await ending.end(x);
      await vi.advanceTimersByTimeAsync(0);

      expect(await x.session()).toBeUndefined();
      const body = await x.stored();
      expect(body?.contentJson).toContain("the final text");
      const after = await x.pointers();
      expect(after.length).toBeGreaterThan(pointersBefore);
      const last = after.at(-1)!;
      expect(body?.headRev).toBe(last.seq);
      const finalScope = ending.finalScope?.(x) ?? x.scopeKey;
      expect(last.scopeKey).toBe(finalScope);
      expect(await x.head(finalScope)).toBeGreaterThanOrEqual(last.seq);
      if (finalScope === x.scopeKey) expect(last.seq).toBeGreaterThan(headBefore);
    });
  });

  it("advances the head when it closes a session it cannot read any more", async () => {
    const x = await live();
    await x.type("the final text");
    await x.materialize();
    expect((await x.stored())?.contentJson).toContain("the final text");
    const pointersBefore = (await x.pointers()).length;
    const otEpoch = (await x.session())!.epoch;
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: x.docId,
      otEpoch,
      version: 2,
      clientId: "a",
      steps: [
        JSON.stringify({
          stepType: "replace",
          from: 9_000,
          to: 9_000,
          slice: { content: [{ type: "text", text: "x" }] },
        }),
      ],
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await x.materialize();
    errors.mockRestore();

    expect(await x.session()).toBeUndefined();
    const after = await x.pointers();
    expect(after).toHaveLength(pointersBefore + 1);
    expect((await x.stored())?.headRev).toBe(after.at(-1)?.seq);
    expect(await x.head(x.scopeA)).toBe(after.at(-1)?.seq);
  });
});
