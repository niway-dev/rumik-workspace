import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema, prosemirrorToMarkdown } from "@rumik/markdown";
import { Node } from "@tiptap/pm/model";
import { ReplaceAroundStep, Step, Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { planBlockMove } from "../../sync-react/src/ot/block-move";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

// Docs editor spec, execution order step 4 (AC9, AC10): the REAL server half of the block-move
// experiment. The two-client collisions run in `packages/sync-react/src/ot/block-move-collision
// .test.ts` over a model of the component's submit rule; this file proves the model's premises on
// the component itself: a move is a standard step that the guarded `submitSteps` wrapper parses,
// a stale submit answers `needs-rebase` with the move, and `materializeOt` replays it into
// `bodies`, so the persisted body and the Markdown export keep the order.

const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });
const wire = (steps: readonly Step[]) => steps.map((step) => JSON.stringify(step.toJSON()));

async function setup() {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const docId = newLogicalId();
  await alice.mutation(api.docs.createDoc, {
    ...w,
    operationId: newLogicalId(),
    docId,
    scopeKey: `team:${s.teamA}`,
    title: "Spec",
  });
  await alice.mutation(api.bodies.saveBody, {
    ...w,
    operationId: newLogicalId(),
    rootKind: "doc",
    rootId: docId,
    baseRev: 0,
    content: doc("A", "B", "C"),
  });
  const { otEpoch } = await alice.mutation(api.docsCollab.enterOt, { ...w, docId });
  const args = { ...w, docId, otEpoch };
  return { t, alice, bob, w, docId, args };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a block move over the real OT component", () => {
  it("is accepted by the guarded wrapper, rebases a concurrent edit into the moved block, and materializes in order", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const base = Node.fromJSON(editorSchema, doc("A", "B", "C"));
    const plan = planBlockMove(base, 1, 2);
    if (!plan.ok) throw new Error(plan.reason);

    // Bob types "2" at the end of B on the base document, before he sees the move.
    // A is 3 tokens (open, "A", close), then B opens (1) and holds "B" (1).
    const bobTr = new Transform(base).insert(3 + 1 + 1, editorSchema.text("2"));

    const first = await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.args,
      version: 1,
      clientId: "alice",
      steps: wire(plan.steps),
    });
    expect(first.status).toBe("synced");
    expect(plan.steps[0]).toBeInstanceOf(ReplaceAroundStep);

    const stale = await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.args,
      version: 1,
      clientId: "bob",
      steps: wire(bobTr.steps),
    });
    expect(stale.status).toBe("needs-rebase");
    if (stale.status !== "needs-rebase") return;
    expect(stale.steps).toEqual(wire(plan.steps));

    // Bob's client rebases his unconfirmed step over the move, as `prosemirror-collab` does.
    const rebased = bobTr.steps.map((step) => step.map(plan.transform.mapping));
    expect(rebased.every((step) => step !== null)).toBe(true);
    const second = await x.bob.mutation(api.docsCollab.submitSteps, {
      ...x.args,
      version: 2,
      clientId: "bob",
      steps: wire(rebased as Step[]),
    });
    expect(second.status).toBe("synced");

    // The materializer writes the log into the body: the order and the edit are both there.
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const body = await x.alice.query(api.bodies.getBody, {
      ...x.w,
      rootKind: "doc",
      rootId: x.docId,
    });
    const persisted = Node.fromJSON(editorSchema, body?.content);
    expect(
      Array.from({ length: persisted.childCount }, (_, i) => persisted.child(i).textContent),
    ).toEqual(["A", "C", "B2"]);
    expect(prosemirrorToMarkdown({ frontmatter: null, content: persisted.toJSON() as never })).toBe(
      "A\n\nC\n\nB2\n",
    );
  });

  it("the naive delete + insert of the same move drops the concurrent edit when it rebases", () => {
    const base = Node.fromJSON(editorSchema, doc("A", "B", "C"));
    const move = new Transform(base);
    const b = base.child(1);
    move.delete(3, 3 + b.nodeSize);
    move.insert(move.doc.content.size, b);
    const edit = new Transform(base).insert(5, editorSchema.text("2"));
    const rebased = edit.steps.map((step) => step.map(move.mapping));
    // The edit sat inside the deleted paragraph: the rebase has nothing to apply it to.
    expect(rebased).toEqual([null]);
  });
});
