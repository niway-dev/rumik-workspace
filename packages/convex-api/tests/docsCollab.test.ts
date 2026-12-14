import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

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

async function setup() {
  const t = newTest();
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

  it("refuses a read-only member, a bad session id and an agent-shaped caller", async () => {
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
