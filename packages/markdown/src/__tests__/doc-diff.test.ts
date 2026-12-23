import { Node } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { docDiffTransform, MAX_DIFF_EDITS } from "../doc-diff";
import { editorSchema } from "../schema";

type Json = Record<string, unknown>;

const paragraph = (text: string): Json => ({
  type: "paragraph",
  content: text === "" ? [] : [{ type: "text", text }],
});
const node = (content: Json[]) => Node.fromJSON(editorSchema, { type: "doc", content });
const doc = (...texts: string[]) => node(texts.map(paragraph));

/** Every step serialized, replayed on `current` from its JSON, and undone again. */
function check(current: Node, next: Node) {
  const tr = docDiffTransform(current, next);
  if (tr === null) {
    expect(current.eq(next)).toBe(true);
    return { steps: 0, bytes: [] as number[] };
  }
  expect(tr.doc.eq(next)).toBe(true);
  const json = tr.steps.map((step) => JSON.stringify(step.toJSON()));
  const replay = new Transform(current);
  for (const raw of json) replay.step(Step.fromJSON(editorSchema, JSON.parse(raw)));
  expect(replay.doc.eq(next)).toBe(true);
  // Undo: the inverted steps, last first, give the old document back.
  const undo = new Transform(tr.doc);
  for (let i = tr.steps.length - 1; i >= 0; i -= 1) {
    undo.step(tr.steps[i]!.invert(tr.docs[i]!));
  }
  expect(undo.doc.eq(current)).toBe(true);
  return { steps: tr.steps.length, bytes: json.map((raw) => new TextEncoder().encode(raw).length) };
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `block number ${i}`);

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

  it("emits one step per changed region, right to left, and never spans an unchanged block", () => {
    const current = doc("top", "a", "middle", "b", "bottom");
    const next = doc("TOP", "a", "middle", "b", "BOTTOM");
    const tr = docDiffTransform(current, next)!;
    const ranges = tr.steps.map((s) => s.toJSON() as { from: number; to: number });
    expect(ranges).toHaveLength(2);
    expect(ranges[0]!.from).toBeGreaterThan(ranges[1]!.from);
    expect(ranges[1]).toMatchObject({ from: 0, to: current.child(0).nodeSize });
    expect(check(current, next).steps).toBe(2);
  });

  it("handles mixed insertions, deletions and rewrites in one diff", () => {
    const current = doc("a", "b", "c", "d", "e", "f");
    for (const next of [
      doc("new", "a", "c", "d", "E!", "f"),
      doc("b", "c", "x", "d", "f", "tail"),
      doc("p", "q"),
      doc("a", "b", "c", "d", "e"),
      doc("b", "c", "d", "e", "f"),
      doc("a", "x", "y", "f"),
    ]) {
      check(current, next);
    }
  });

  it("handles repeated and empty blocks", () => {
    check(doc("", "", "x"), doc("", "y", "", "x"));
    check(doc("", "a", "", "a", ""), doc("a", "", "a"));
    check(doc("x", "x", "x"), doc("x", "x"));
    check(doc(""), doc("a"));
    check(doc("a"), doc(""));
  });

  it("handles nested lists, tables and marks", () => {
    const item = (text: string, extra: Json[] = []): Json => ({
      type: "listItem",
      content: [paragraph(text), ...extra],
    });
    const list = (...items: Json[]): Json => ({ type: "bulletList", content: items });
    const cell = (text: string, type = "tableCell"): Json => ({
      type,
      content: [paragraph(text)],
    });
    const table = (value: string): Json => ({
      type: "table",
      content: [
        { type: "tableRow", content: [cell("h", "tableHeader")] },
        { type: "tableRow", content: [cell(value)] },
      ],
    });
    const marked = (mark: string): Json => ({
      type: "paragraph",
      content: [{ type: "text", text: "word", marks: [{ type: mark }] }],
    });
    const current = node([
      list(item("one", [list(item("nested"))])),
      paragraph("keep"),
      table("v1"),
      marked("bold"),
    ]);
    const next = node([
      list(item("one", [list(item("nested changed"))])),
      paragraph("keep"),
      table("v2"),
      marked("italic"),
    ]);
    // `keep` separates the list from the table and the marked paragraph.
    expect(check(current, next).steps).toBe(2);
  });

  it("falls back to one replacement of the changed span past the edit bound", () => {
    // Every block of the span differs, so the edit script is twice the span.
    const size = MAX_DIFF_EDITS / 2 + 1;
    const current = node([paragraph("keep"), ...numbered(size).map(paragraph)]);
    const next = node([
      paragraph("keep"),
      ...numbered(size).map((text) => paragraph(`new ${text}`)),
    ]);
    expect(check(current, next).steps).toBe(1);
  });

  it("finds a shortest edit script: it keeps as many blocks as an LCS table would", () => {
    const blocks = fc.array(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 14 });
    const lcs = (a: string[], b: string[]): number => {
      const row = Array.from({ length: b.length + 1 }, () => 0);
      for (const left of a) {
        let diagonal = 0;
        for (let j = 1; j <= b.length; j += 1) {
          const above = row[j]!;
          row[j] = left === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]!);
          diagonal = above;
        }
      }
      return row[b.length]!;
    };
    fc.assert(
      fc.property(blocks, blocks, (a, b) => {
        const tr = docDiffTransform(doc(...a), doc(...b));
        if (tr === null) return;
        // The blocks no step range covers were kept.
        let replaced = 0;
        for (const [index, step] of tr.steps.entries()) {
          const { from, to } = step.toJSON() as { from: number; to: number };
          const before = tr.docs[index]!;
          replaced += before.slice(from, to).content.childCount;
        }
        expect(a.length - replaced).toBe(lcs(a, b));
      }),
      { numRuns: 300 },
    );
  });

  it("gives the target for any pair of documents", () => {
    const blocks = fc.array(fc.constantFrom("", "a", "b", "c", "d"), {
      minLength: 1,
      maxLength: 12,
    });
    fc.assert(
      fc.property(blocks, blocks, (a, b) => {
        check(doc(...a), doc(...b));
      }),
      { numRuns: 300 },
    );
  });

  // Benchmark: the sizes a long spec doc reaches and beyond. The bound is loose on purpose (CI).
  it.each([500, 2_000, 5_000])(
    "diffs distant top and bottom edits of %i blocks in small steps that spare the middle",
    (size) => {
      const texts = numbered(size);
      const current = doc(...texts);
      const next = doc("changed top", ...texts.slice(1, -1), "changed bottom");
      const started = performance.now();
      const tr = docDiffTransform(current, next)!;
      const elapsed = performance.now() - started;
      const bytes = tr.steps.map(
        (s) => new TextEncoder().encode(JSON.stringify(s.toJSON())).length,
      );
      console.info(
        `docDiff ${size} blocks: ${elapsed.toFixed(1)} ms, step bytes ${bytes.join(",")}`,
      );
      expect(tr.doc.eq(next)).toBe(true);
      expect(tr.steps).toHaveLength(2);
      expect(Math.max(...bytes)).toBeLessThan(200);
      expect(elapsed).toBeLessThan(5_000);
      // Typing in a middle block, not yet sent, survives the diff rebased over it.
      let middle = 1;
      for (let i = 0; i < size / 2; i += 1) middle += current.child(i).nodeSize;
      const typed = new Transform(current).insert(middle, editorSchema.text("typed "));
      for (const step of tr.steps) typed.step(step.map(typed.mapping.slice(0, 1))!);
      expect(typed.doc.child(size / 2).textContent).toBe(`typed block number ${size / 2}`);
      expect(typed.doc.child(0).textContent).toBe("changed top");
      expect(typed.doc.child(size - 1).textContent).toBe("changed bottom");
    },
  );
});
