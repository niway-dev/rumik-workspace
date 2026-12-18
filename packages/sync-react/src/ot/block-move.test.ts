import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { Node } from "@tiptap/pm/model";
import { Mapping, Step, Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";
import {
  blockMoveAvailability,
  blockStart,
  captureMoveIntent,
  inverseMoveIntent,
  planBlockMove,
  resolveMoveIntent,
} from "./block-move";
import { para, textsOf } from "./block-move-harness";

const markdown = (source: string): Node =>
  Node.fromJSON(editorSchema, markdownToProsemirror(source).content);

/** One of every top-level block the editor supports, then plain paragraphs to move past. */
const EVERY_BLOCK = markdown(
  [
    "A paragraph with **bold**, a [link](https://example.com) and [[Some Doc]]",
    "",
    "## A heading",
    "",
    "- first",
    "- second",
    "  - nested",
    "",
    "1. one",
    "2. two",
    "",
    "- [ ] open task",
    "- [x] done task",
    "  - [ ] nested task",
    "",
    "> a quote",
    "",
    "| Name | Role |",
    "| --- | --- |",
    "| Ana | Admin |",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "> [!NOTE]",
    "> a callout",
    "",
    "---",
    "",
    "Last paragraph",
  ].join("\n"),
);

const names = (doc: Node) =>
  Array.from({ length: doc.childCount }, (_, i) => doc.child(i).type.name);

describe("planBlockMove", () => {
  it("reads the block kinds of the fixture it moves", () => {
    expect(names(EVERY_BLOCK)).toEqual([
      "paragraph",
      "heading",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "table",
      "codeBlock",
      "callout",
      "horizontalRule",
      "paragraph",
    ]);
  });

  // AC9: every supported block, first and last, up and down.
  for (let index = 0; index < 11; index += 1) {
    for (const [label, target] of [
      ["to the first place", 0],
      ["to the last place", 10],
      ["one place down", Math.min(index + 1, 10)],
      ["one place up", Math.max(index - 1, 0)],
    ] as const) {
      if (target === index) continue;
      it(`moves block ${index} (${names(EVERY_BLOCK)[index]}) ${label}, whole`, () => {
        const plan = planBlockMove(EVERY_BLOCK, index, target);
        if (!plan.ok) throw new Error(plan.reason);
        const expected = Array.from({ length: 11 }, (_, i) => EVERY_BLOCK.child(i));
        const [moved] = expected.splice(index, 1);
        expected.splice(target, 0, moved as Node);
        const after = plan.transform.doc;
        expect(after.childCount).toBe(11);
        after.check();
        for (let i = 0; i < 11; i += 1) expect(after.child(i).eq(expected[i] as Node)).toBe(true);
        // The steps are what the server parses and replays.
        let replayed = EVERY_BLOCK;
        for (const step of plan.steps) {
          const wire = Step.fromJSON(editorSchema, JSON.parse(JSON.stringify(step.toJSON())));
          const result = wire.apply(replayed);
          expect(result.failed).toBeNull();
          replayed = result.doc as Node;
        }
        expect(replayed.eq(after)).toBe(true);
        // Markdown export lists the same order.
        expect(prosemirrorToMarkdown({ frontmatter: null, content: after.toJSON() as never })).toBe(
          prosemirrorToMarkdown({
            frontmatter: null,
            content: { type: "doc", content: expected.map((node) => node.toJSON()) } as never,
          }),
        );
      });
    }
  }

  it("moves a block across several others in one step", () => {
    const doc = Node.fromJSON(editorSchema, {
      type: "doc",
      content: ["A", "B", "C", "D", "E"].map(para),
    });
    const down = planBlockMove(doc, 0, 4);
    const up = planBlockMove(doc, 4, 1);
    if (!down.ok || !up.ok) throw new Error("expected plans");
    expect(textsOf(down.transform.doc)).toEqual(["B", "C", "D", "E", "A"]);
    expect(textsOf(up.transform.doc)).toEqual(["A", "E", "B", "C", "D"]);
    expect(down.steps).toHaveLength(1);
  });

  it("keeps marks, links and attributes of the moved block, not a copy of its text", () => {
    const plan = planBlockMove(EVERY_BLOCK, 0, 3);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.transform.doc.child(3).toJSON()).toEqual(EVERY_BLOCK.child(0).toJSON());
  });

  it("moves a one-line paragraph on its own; a Shift+Enter line stays inside its paragraph", () => {
    const doc = Node.fromJSON(editorSchema, {
      type: "doc",
      content: [
        para("one line"),
        {
          type: "paragraph",
          content: [
            { type: "text", text: "first" },
            { type: "hardBreak" },
            { type: "text", text: "second" },
          ],
        },
        para("a long line ".repeat(40).trim()),
      ],
    });
    expect(doc.childCount).toBe(3);
    const plan = planBlockMove(doc, 1, 0);
    if (!plan.ok) throw new Error(plan.reason);
    const after = plan.transform.doc;
    expect(after.childCount).toBe(3);
    expect(after.child(0).childCount).toBe(3); // first, break, second: one paragraph
    expect(after.child(1).textContent).toBe("one line");
  });

  it("refuses a move that is out of range or goes nowhere", () => {
    const doc = Node.fromJSON(editorSchema, { type: "doc", content: ["A", "B"].map(para) });
    expect(planBlockMove(doc, 0, 2)).toEqual({ ok: false, reason: "out-of-range" });
    expect(planBlockMove(doc, -1, 0)).toEqual({ ok: false, reason: "out-of-range" });
    expect(planBlockMove(doc, 0.5, 1)).toEqual({ ok: false, reason: "out-of-range" });
    expect(planBlockMove(doc, 1, 1)).toEqual({ ok: false, reason: "same-position" });
  });

  it("maps a cursor inside the moved block to the block's new place", () => {
    const doc = Node.fromJSON(editorSchema, { type: "doc", content: ["A", "BB", "C"].map(para) });
    const plan = planBlockMove(doc, 1, 2);
    if (!plan.ok) throw new Error(plan.reason);
    const cursor = blockStart(doc, 1) + 2; // between the two Bs
    const mapped = plan.transform.mapping.map(cursor);
    expect(plan.transform.doc.textBetween(mapped - 1, mapped + 1)).toBe("BB");
  });
});

describe("move intents follow the original block, never its text", () => {
  const same = Node.fromJSON(editorSchema, {
    type: "doc",
    content: ["x", "x", "x", "y"].map(para),
  });

  it("resolves on the document it was captured on", () => {
    const intent = captureMoveIntent(same, 1, 3);
    expect(intent && resolveMoveIntent(same, intent)).toEqual({ status: "ready", from: 1, to: 3 });
  });

  it("follows the block through an insert above it, with identical neighbours", () => {
    const intent = captureMoveIntent(same, 1, 3);
    if (intent === null) throw new Error("expected an intent");
    const tr = new Transform(same).insert(0, editorSchema.nodeFromJSON(para("x")));
    expect(resolveMoveIntent(tr.doc, intent, tr.mapping)).toEqual({
      status: "ready",
      from: 2,
      to: 4,
    });
  });

  it("follows the block through an edit inside it", () => {
    const intent = captureMoveIntent(same, 1, 3);
    if (intent === null) throw new Error("expected an intent");
    const tr = new Transform(same).insert(blockStart(same, 1) + 2, editorSchema.text("!"));
    expect(resolveMoveIntent(tr.doc, intent, tr.mapping)).toMatchObject({
      status: "ready",
      from: 1,
    });
  });

  it("cancels when the source is deleted, even if an identical block remains", () => {
    const intent = captureMoveIntent(same, 1, 3);
    if (intent === null) throw new Error("expected an intent");
    const tr = new Transform(same).delete(blockStart(same, 1), blockStart(same, 2));
    expect(resolveMoveIntent(tr.doc, intent, tr.mapping)).toEqual({
      status: "cancelled",
      reason: "source-gone",
    });
  });

  it("cancels when the destination is deleted", () => {
    const intent = captureMoveIntent(same, 1, 3);
    if (intent === null) throw new Error("expected an intent");
    const tr = new Transform(same).delete(blockStart(same, 3), blockStart(same, 4));
    expect(resolveMoveIntent(tr.doc, intent, tr.mapping)).toEqual({
      status: "cancelled",
      reason: "destination-gone",
    });
  });

  it("an empty paragraph keeps its identity after its text is deleted", () => {
    const doc = Node.fromJSON(editorSchema, { type: "doc", content: ["A", "BB", "C"].map(para) });
    const intent = captureMoveIntent(doc, 1, 2);
    if (intent === null) throw new Error("expected an intent");
    const tr = new Transform(doc).delete(blockStart(doc, 1) + 1, blockStart(doc, 1) + 3);
    expect(resolveMoveIntent(tr.doc, intent, tr.mapping)).toEqual({
      status: "ready",
      from: 1,
      to: 2,
    });
  });

  it("cancels when another move put the destination on the other side", () => {
    const doc = Node.fromJSON(editorSchema, { type: "doc", content: ["A", "B", "C"].map(para) });
    const intent = captureMoveIntent(doc, 0, 1); // A after B
    const other = planBlockMove(doc, 1, 0); // somebody moved B before A
    if (intent === null || !other.ok) throw new Error("expected plans");
    expect(resolveMoveIntent(other.transform.doc, intent, other.transform.mapping)).toMatchObject({
      status: "cancelled",
    });
  });

  it("follows a block that another move carried elsewhere (its content is retained)", () => {
    const doc = Node.fromJSON(editorSchema, {
      type: "doc",
      content: ["A", "B", "C", "D"].map(para),
    });
    const intent = captureMoveIntent(doc, 0, 2); // A after C
    const other = planBlockMove(doc, 0, 1); // somebody moved A after B
    if (intent === null || !other.ok) throw new Error("expected plans");
    // A sits at index 1 now and C at 2: the request (A after C) still means something.
    expect(resolveMoveIntent(other.transform.doc, intent, other.transform.mapping)).toEqual({
      status: "ready",
      from: 1,
      to: 2,
    });
  });

  it("anchors a horizontal rule by its boundary", () => {
    const doc = markdown("one\n\n---\n\ntwo");
    const intent = captureMoveIntent(doc, 1, 2);
    expect(intent?.source.leaf).toBe(true);
    if (intent === null) throw new Error("expected an intent");
    expect(resolveMoveIntent(doc, intent)).toEqual({ status: "ready", from: 1, to: 2 });
  });

  it("undo is a forward move that goes back to the old order", () => {
    const doc = Node.fromJSON(editorSchema, {
      type: "doc",
      content: ["A", "B", "C", "D"].map(para),
    });
    for (const [from, to] of [
      [0, 3],
      [3, 0],
      [1, 2],
    ] as const) {
      const plan = planBlockMove(doc, from, to);
      if (!plan.ok) throw new Error(plan.reason);
      const undo = inverseMoveIntent(plan.transform.doc, from, to);
      if (undo === null) throw new Error("expected an undo intent");
      const resolved = resolveMoveIntent(plan.transform.doc, undo);
      if (resolved.status !== "ready") throw new Error("expected ready");
      const back = planBlockMove(plan.transform.doc, resolved.from, resolved.to);
      if (!back.ok) throw new Error(back.reason);
      expect(back.transform.doc.eq(doc)).toBe(true);
    }
  });

  it("a Mapping of nothing resolves like no mapping", () => {
    const intent = captureMoveIntent(same, 0, 2);
    if (intent === null) throw new Error("expected an intent");
    expect(resolveMoveIntent(same, intent, new Mapping())).toEqual(resolveMoveIntent(same, intent));
  });
});

describe("blockMoveAvailability: the controls stay off while collaboration is unproven", () => {
  it("allows a solo, writable editor", () => {
    expect(blockMoveAvailability({ readOnly: false, otAttached: false })).toEqual({
      enabled: true,
    });
  });
  it("refuses a read-only editor", () => {
    expect(blockMoveAvailability({ readOnly: true, otAttached: false })).toEqual({
      enabled: false,
      reason: "read-only",
    });
  });
  it("refuses an editor attached to a live OT session", () => {
    expect(blockMoveAvailability({ readOnly: false, otAttached: true })).toEqual({
      enabled: false,
      reason: "collaboration-unproven",
    });
  });
});
