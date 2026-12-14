import { Node } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { docDiffTransform } from "../doc-diff";
import { editorSchema } from "../schema";

const doc = (...texts: string[]) =>
  Node.fromJSON(editorSchema, {
    type: "doc",
    content: texts.map((text) => ({
      type: "paragraph",
      content: text === "" ? [] : [{ type: "text", text }],
    })),
  });

describe("docDiffTransform", () => {
  it("is null for equal documents", () => {
    expect(docDiffTransform(doc("a", "b"), doc("a", "b"))).toBeNull();
  });

  it("replaces only the blocks that differ and keeps the rest", () => {
    const current = doc("one", "two", "three");
    const tr = docDiffTransform(current, doc("one", "TWO", "three"));
    expect(tr?.doc.eq(doc("one", "TWO", "three"))).toBe(true);
    // The step range stays inside the middle block: the first and last blocks are not touched.
    const [step] = tr!.steps.map((s) => s.toJSON() as { from: number; to: number });
    expect(step!.from).toBe(current.child(0).nodeSize);
    expect(step!.to).toBe(current.child(0).nodeSize + current.child(1).nodeSize);
  });

  it("handles an insertion, a deletion and a total rewrite", () => {
    const base = doc("a", "b", "c");
    for (const next of [doc("a", "x", "b", "c"), doc("a", "c"), doc("p", "q")]) {
      expect(docDiffTransform(base, next)?.doc.eq(next)).toBe(true);
    }
  });

  it("handles identical-looking repeated blocks", () => {
    const base = doc("", "", "x");
    const next = doc("", "y", "", "x");
    expect(docDiffTransform(base, next)?.doc.eq(next)).toBe(true);
  });
});
