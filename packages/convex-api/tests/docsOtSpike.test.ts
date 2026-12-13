import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import presenceTest from "@convex-dev/presence/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { identityFor, newTest, seedWorkspace } from "./helpers";

// Layer 7.0 spike, server half: the five guarded component wrappers, the presence wrappers, the
// solo -> OT handover, scheduled materialization, and the three-way `transform`, all inside
// convex-test's edge-runtime (a V8-based environment with no DOM). It is a close stand-in for
// Convex's isolate, not the isolate: a real `convex dev` push is the final check.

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
  return {
    t,
    w,
    s,
    olivia: t.withIdentity(s.olivia.identity),
    alice: t.withIdentity(s.alice.identity),
    bob: t.withIdentity(s.bob.identity),
  };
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

/** The steps that append `text` as a new paragraph to the document `json`. */
function appendParagraph(json: unknown, text: string): string[] {
  const node = Node.fromJSON(editorSchema, json);
  const tr = new Transform(node);
  tr.insert(node.content.size, editorSchema.nodes.paragraph.create(null, editorSchema.text(text)));
  return tr.steps.map((step) => JSON.stringify(step.toJSON()));
}

/** The steps that replace the whole text of paragraph `index` with `text`. */
function editParagraph(json: unknown, index: number, text: string): string[] {
  const node = Node.fromJSON(editorSchema, json);
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += node.child(i).nodeSize;
  const tr = new Transform(node);
  tr.replaceWith(pos + 1, pos + 1 + node.child(index).content.size, editorSchema.text(text));
  return tr.steps.map((step) => JSON.stringify(step.toJSON()));
}

beforeEach(() => {
  process.env.DOCS_OT_SPIKE = "1";
});
afterEach(() => {
  delete process.env.DOCS_OT_SPIKE;
  vi.useRealTimers();
});

describe("V8: the shared schema, the component and materialization", () => {
  it("builds the editor schema with no DOM and applies a step", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(Object.keys(editorSchema.nodes)).toEqual(
      expect.arrayContaining(["doc", "paragraph", "table", "callout", "wikiLink"]),
    );
    const [step] = appendParagraph(doc("one"), "two");
    expect(step).toContain("replace");
  });
});

describe("spike gate and guard", () => {
  it("is NOT_FOUND unless the deployment sets DOCS_OT_SPIKE", async () => {
    const { olivia, w } = await setup();
    delete process.env.DOCS_OT_SPIKE;
    expect(
      await errorOf(() => olivia.mutation(api.docsOtSpike.seedSpikeDoc, { ...w, docId: "d1" })),
    ).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a caller who is not a member of the workspace", async () => {
    const { t, w, olivia } = await setup();
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, { ...w, docId: "d1" });
    const outsider = t.withIdentity(identityFor("outsider@example.com"));
    expect(
      await errorOf(() => outsider.query(api.docsOtSpike.getSpikeDoc, { ...w, docId: "d1" })),
    ).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses a malformed document id", async () => {
    const { olivia, w } = await setup();
    expect(
      await errorOf(() =>
        olivia.mutation(api.docsOtSpike.seedSpikeDoc, { ...w, docId: "a:b/../c" }),
      ),
    ).toMatchObject({
      code: "VALIDATION",
    });
  });

  it("refuses sync calls without a live OT session or at a stale epoch", async () => {
    const { olivia, w } = await setup();
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, { ...w, docId: "d1" });
    expect(
      await errorOf(() =>
        olivia.query(api.docsCollab.latestVersion, { ...w, docId: "d1", otEpoch: 1 }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
    const { otEpoch } = await olivia.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" });
    expect(
      await errorOf(() =>
        olivia.query(api.docsCollab.latestVersion, { ...w, docId: "d1", otEpoch: otEpoch + 1 }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
  });
});

describe("solo -> OT handover", () => {
  it("answers OT_ACTIVE to a solo save, lets Editor #1 replay unsaved typing into OT, and materializes", async () => {
    vi.useFakeTimers();
    const { t, w, olivia, alice } = await setup();
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, {
      ...w,
      docId: "d1",
      contentJson: JSON.stringify(doc("one")),
    });
    const saved = await olivia.mutation(api.docsOtSpike.spikeSaveBody, {
      ...w,
      docId: "d1",
      baseRev: 1,
      contentJson: JSON.stringify(doc("one", "two")),
    });
    expect(saved.rev).toBe(2);

    // Editor #2 joins: the session opens at the stored body.
    const entered = await alice.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" });
    expect(entered).toEqual({ otEpoch: 1, baseBodyRev: 2 });
    // Idempotent for a third caller.
    expect(await olivia.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" })).toEqual(entered);

    // Editor #1 had typed "three" locally and tries its solo save: refused with the handover data.
    const refused = await errorOf(() =>
      olivia.mutation(api.docsOtSpike.spikeSaveBody, {
        ...w,
        docId: "d1",
        baseRev: 2,
        contentJson: JSON.stringify(doc("one", "two", "three")),
      }),
    );
    expect(refused).toMatchObject({
      code: "CONFLICT",
      reason: "OT_ACTIVE",
      otEpoch: 1,
      baseBodyRev: 2,
    });

    // It replays the unsaved delta (diff against `baseBodyRev`) into OT: zero lost keystrokes.
    const base = { ...w, docId: "d1", otEpoch: 1 };
    const version = await olivia.query(api.docsCollab.latestVersion, base);
    expect(version).toBe(1);
    const replay = await olivia.mutation(api.docsCollab.submitSteps, {
      ...base,
      version: 1,
      clientId: "editor-1",
      steps: appendParagraph(doc("one", "two"), "three"),
    });
    expect(replay.status).toBe("synced");

    // Editor #2 reads it back through the guarded queries.
    const { steps } = await alice.query(api.docsCollab.getSteps, { ...base, version: 1 });
    expect(steps).toHaveLength(1);

    // Nobody saves or closes: the scheduled materialization writes the body and closes the session.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await olivia.query(api.docsOtSpike.getSpikeDoc, { ...w, docId: "d1" });
    expect(after).toMatchObject({ otActive: false, rev: 3 });
    expect(JSON.parse(after!.contentJson)).toEqual(doc("one", "two", "three"));
    // The solo tier works again, on the new `rev`.
    expect(
      (
        await olivia.mutation(api.docsOtSpike.spikeSaveBody, {
          ...w,
          docId: "d1",
          baseRev: 3,
          contentJson: JSON.stringify(doc("done")),
        })
      ).rev,
    ).toBe(4);
  });

  it("flushes to the body even if every client crashes right after its last step", async () => {
    vi.useFakeTimers();
    const { t, w, olivia } = await setup();
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, {
      ...w,
      docId: "d1",
      contentJson: JSON.stringify(doc("one")),
    });
    await olivia.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" });
    await olivia.mutation(api.docsCollab.submitSteps, {
      ...w,
      docId: "d1",
      otEpoch: 1,
      version: 1,
      clientId: "c1",
      steps: appendParagraph(doc("one"), "crash"),
    });
    // No snapshot, no leave, no further call: only the server job is left.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await olivia.query(api.docsOtSpike.getSpikeDoc, { ...w, docId: "d1" });
    expect(after?.otActive).toBe(false);
    expect(JSON.parse(after!.contentJson)).toEqual(doc("one", "crash"));
  });

  it("reports needs-rebase to a stale writer and answers ten writers at one version with one synced and nine needs-rebase", async () => {
    const { t, w, olivia } = await setup();
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, {
      ...w,
      docId: "d1",
      contentJson: JSON.stringify(doc("one")),
    });
    await olivia.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        olivia.mutation(api.docsCollab.submitSteps, {
          ...w,
          docId: "d1",
          otEpoch: 1,
          version: 1,
          clientId: `c${i}`,
          steps: appendParagraph(doc("one"), `w${i}`),
        }),
      ),
    );
    // convex-test serializes mutations, so this proves the protocol (one winner at version 1, the
    // rest told to rebase), not Convex's OCC retry rate: that needs the live deployment.
    expect(results.filter((r) => r.status === "synced")).toHaveLength(1);
    expect(results.filter((r) => r.status === "needs-rebase")).toHaveLength(9);
    expect(
      await olivia.query(api.docsCollab.latestVersion, { ...w, docId: "d1", otEpoch: 1 }),
    ).toBe(2);
    void t;
  });
});

describe("three-way transform of a draft Publish over a live OT session", () => {
  async function liveSession() {
    vi.useFakeTimers();
    const ctx = await setup();
    const { w, olivia } = ctx;
    await olivia.mutation(api.docsOtSpike.seedSpikeDoc, {
      ...w,
      docId: "d1",
      contentJson: JSON.stringify(doc("alpha", "bravo", "charlie")),
    });
    await olivia.mutation(api.docsOtSpike.enterOt, { ...w, docId: "d1" });
    // A concurrent OT edit lands on block 2.
    await olivia.mutation(api.docsCollab.submitSteps, {
      ...w,
      docId: "d1",
      otEpoch: 1,
      version: 1,
      clientId: "live",
      steps: editParagraph(doc("alpha", "bravo", "charlie"), 2, "CHARLIE LIVE"),
    });
    return ctx;
  }

  it("keeps both sides when the edits touch different blocks, then round-trips through Markdown", async () => {
    const { t, w, olivia } = await liveSession();
    const merged = await olivia.mutation(api.docsOtSpike.spikeMergeIncoming, {
      ...w,
      docId: "d1",
      baseJson: JSON.stringify(doc("alpha", "bravo", "charlie")),
      incomingJson: JSON.stringify(doc("ALPHA DRAFT", "bravo", "charlie")),
    });
    const mergedDoc = JSON.parse(merged.contentJson);
    expect(mergedDoc).toEqual(doc("ALPHA DRAFT", "bravo", "CHARLIE LIVE"));

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const body = await olivia.query(api.docsOtSpike.getSpikeDoc, { ...w, docId: "d1" });
    expect(JSON.parse(body!.contentJson)).toEqual(mergedDoc);

    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: mergedDoc });
    expect(markdown).toContain("ALPHA DRAFT");
    expect(markdownToProsemirror(markdown).content).toEqual(mergedDoc);
  });

  it("answers CONFLICT and writes nothing when both sides edit the same block", async () => {
    const { t, w, olivia } = await liveSession();
    const error = await errorOf(() =>
      olivia.mutation(api.docsOtSpike.spikeMergeIncoming, {
        ...w,
        docId: "d1",
        baseJson: JSON.stringify(doc("alpha", "bravo", "charlie")),
        incomingJson: JSON.stringify(doc("alpha", "bravo", "CHARLIE DRAFT")),
      }),
    );
    expect(error).toMatchObject({ code: "CONFLICT", reason: "MERGE_CONFLICT", blocks: [2] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const body = await olivia.query(api.docsOtSpike.getSpikeDoc, { ...w, docId: "d1" });
    expect(JSON.parse(body!.contentJson)).toEqual(doc("alpha", "bravo", "CHARLIE LIVE"));
  });
});

describe("presence behind the guard", () => {
  it("derives the userId from the verified member, lists the room, and leaves explicitly", async () => {
    const { w, s, olivia, alice, bob } = await setup();
    const a = await olivia.mutation(api.docsPresence.heartbeat, {
      ...w,
      docId: "d1",
      sessionId: "s-olivia",
    });
    const b = await alice.mutation(api.docsPresence.heartbeat, {
      ...w,
      docId: "d1",
      sessionId: "s-alice",
    });
    expect(a.sessionToken).not.toEqual(b.sessionToken);
    const online = await bob.query(api.docsPresence.list, { ...w, docId: "d1" });
    expect(online.map((u) => u.userId).sort()).toEqual(
      [s.olivia.memberId, s.alice.memberId].sort(),
    );

    await alice.mutation(api.docsPresence.leave, { ...w, sessionToken: b.sessionToken });
    const after = await bob.query(api.docsPresence.list, { ...w, docId: "d1" });
    expect(after.map((u) => u.userId)).toEqual([s.olivia.memberId]);
  });

  it("keeps rooms apart per document", async () => {
    const { w, olivia, alice } = await setup();
    await olivia.mutation(api.docsPresence.heartbeat, { ...w, docId: "d1", sessionId: "s1" });
    expect(await alice.query(api.docsPresence.list, { ...w, docId: "d2" })).toEqual([]);
  });
});
