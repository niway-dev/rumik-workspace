import { describe, expect, it } from "vitest";
import {
  canonicalBlock,
  mergeBlocks,
  mergeDocuments,
  resolveMerge,
  type Block,
  type MergeHunk,
} from "../index";

const p = (text: string): Block => ({ type: "paragraph", content: [{ type: "text", text }] });
const empty = (): Block => ({ type: "paragraph" });
const h = (text: string): Block => ({
  type: "heading",
  attrs: { level: 2 },
  content: [{ type: "text", text }],
});
const rule = (): Block => ({ type: "horizontalRule" });
const doc = (...blocks: Block[]) => ({ type: "doc", content: blocks });
const texts = (blocks: Block[]) => blocks.map((b) => JSON.stringify(b));

/** The merged blocks of a clean result. */
function clean(base: Block[], mine: Block[], theirs: Block[]): Block[] {
  const result = mergeBlocks(base, mine, theirs);
  expect(result.conflictCount).toBe(0);
  const resolved = resolveMerge(result, {});
  expect(resolved.status).toBe("resolved");
  return resolved.status === "resolved" ? resolved.blocks : [];
}

function conflicts(base: Block[], mine: Block[], theirs: Block[]) {
  const result = mergeBlocks(base, mine, theirs);
  return result.hunks.filter(
    (hunk): hunk is Extract<MergeHunk, { kind: "conflict" }> => hunk.kind === "conflict",
  );
}

describe("canonicalBlock", () => {
  it("is independent of key order", () => {
    expect(canonicalBlock({ type: "heading", attrs: { level: 2, id: "a" } })).toBe(
      canonicalBlock({ attrs: { id: "a", level: 2 }, type: "heading" }),
    );
  });
});

describe("mergeBlocks: golden cases", () => {
  const base = [h("Plan"), p("alpha"), p("beta"), p("gamma"), p("delta")];

  it("untouched on both sides: stays as is, no conflict", () => {
    expect(texts(clean(base, base, base))).toEqual(texts(base));
  });

  it("only mine changed a block: auto-merges mine", () => {
    const mine = [h("Plan"), p("alpha"), p("beta v2"), p("gamma"), p("delta")];
    expect(texts(clean(base, mine, base))).toEqual(texts(mine));
  });

  it("only theirs changed a block: auto-merges theirs", () => {
    const theirs = [h("Plan"), p("alpha"), p("beta"), p("gamma"), p("delta v2")];
    expect(texts(clean(base, base, theirs))).toEqual(texts(theirs));
  });

  it("each side changed a different block, even next to each other: both edits land", () => {
    const mine = [h("Plan"), p("alpha v2"), p("beta"), p("gamma"), p("delta")];
    const theirs = [h("Plan"), p("alpha"), p("beta v2"), p("gamma"), p("delta")];
    expect(texts(clean(base, mine, theirs))).toEqual(
      texts([h("Plan"), p("alpha v2"), p("beta v2"), p("gamma"), p("delta")]),
    );
  });

  it("inserts at different anchors both land, in document order", () => {
    const mine = [h("Plan"), p("mine first"), p("alpha"), p("beta"), p("gamma"), p("delta")];
    const theirs = [h("Plan"), p("alpha"), p("beta"), p("gamma"), p("delta"), p("theirs last")];
    expect(texts(clean(base, mine, theirs))).toEqual(
      texts([
        h("Plan"),
        p("mine first"),
        p("alpha"),
        p("beta"),
        p("gamma"),
        p("delta"),
        p("theirs last"),
      ]),
    );
  });

  it("both sides made the same change: taken once", () => {
    const both = [h("Plan"), p("alpha"), p("beta v2"), p("gamma"), p("delta")];
    expect(texts(clean(base, both, both))).toEqual(texts(both));
  });

  it("one side deleted a block the other left alone: deleted", () => {
    const mine = [h("Plan"), p("alpha"), p("gamma"), p("delta")];
    expect(texts(clean(base, mine, base))).toEqual(texts(mine));
  });

  it("both sides deleted the same block: deleted once", () => {
    const both = [h("Plan"), p("alpha"), p("gamma"), p("delta")];
    expect(texts(clean(base, both, both))).toEqual(texts(both));
  });

  it("both sides modified the same block differently: conflict with all three versions", () => {
    const mine = [h("Plan"), p("alpha"), p("beta mine"), p("gamma"), p("delta")];
    const theirs = [h("Plan"), p("alpha"), p("beta theirs"), p("gamma"), p("delta")];
    const found = conflicts(base, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("modify-modify");
    expect(texts(found[0]?.base ?? [])).toEqual(texts([p("beta")]));
    expect(texts(found[0]?.mine ?? [])).toEqual(texts([p("beta mine")]));
    expect(texts(found[0]?.theirs ?? [])).toEqual(texts([p("beta theirs")]));
  });

  it("delete versus modify: conflict", () => {
    const mine = [h("Plan"), p("alpha"), p("gamma"), p("delta")];
    const theirs = [h("Plan"), p("alpha"), p("beta v2"), p("gamma"), p("delta")];
    const found = conflicts(base, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("delete-modify");
    expect(found[0]?.mine).toEqual([]);
    expect(texts(found[0]?.theirs ?? [])).toEqual(texts([p("beta v2")]));
    // The reverse direction is the same conflict with the sides swapped.
    const swapped = conflicts(base, theirs, mine);
    expect(swapped[0]?.reason).toBe("delete-modify");
    expect(swapped[0]?.theirs).toEqual([]);
  });

  it("moving a section on one side while editing it on the other: conflict, as one unit", () => {
    // Mine moves `beta` to the end; theirs edits `beta` in place.
    const mine = [h("Plan"), p("alpha"), p("gamma"), p("delta"), p("beta")];
    const theirs = [h("Plan"), p("alpha"), p("beta v2"), p("gamma"), p("delta")];
    const found = conflicts(base, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("delete-modify");
    // Resolving it picks one whole side: no duplicate `beta` is left behind.
    const result = mergeBlocks(base, mine, theirs);
    const hunk = found[0];
    const keepTheirs = resolveMerge(result, { [hunk?.id ?? -1]: hunk?.theirs ?? [] });
    const keepMine = resolveMerge(result, { [hunk?.id ?? -1]: hunk?.mine ?? [] });
    expect(keepTheirs.status === "resolved" ? texts(keepTheirs.blocks) : []).toEqual(texts(theirs));
    expect(keepMine.status === "resolved" ? texts(keepMine.blocks) : []).toEqual(texts(mine));
  });

  it("a block moved to an anchor where the other side inserts: conflict, not a silent merge", () => {
    const small = [p("A"), p("B"), p("C")];
    // Mine moves `C` to the top; theirs inserts `Z` at the top.
    const found = conflicts(small, [p("C"), p("A"), p("B")], [p("Z"), p("A"), p("B"), p("C")]);
    expect(found.length).toBeGreaterThan(0);
    // The same at the end of the doc: mine moves `A` to the end, theirs appends `Z`.
    const atEnd = conflicts(small, [p("B"), p("C"), p("A")], [p("A"), p("B"), p("C"), p("Z")]);
    expect(atEnd.length).toBeGreaterThan(0);
  });

  it("insert versus insert at the same anchor with different content: conflict", () => {
    const mine = [h("Plan"), p("alpha"), p("mine note"), p("beta"), p("gamma"), p("delta")];
    const theirs = [h("Plan"), p("alpha"), p("their note"), p("beta"), p("gamma"), p("delta")];
    const found = conflicts(base, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("insert-insert");
    expect(found[0]?.base).toEqual([]);
  });

  it("insert versus insert with the same content at the same anchor: taken once", () => {
    const both = [h("Plan"), p("alpha"), p("same note"), p("beta"), p("gamma"), p("delta")];
    expect(texts(clean(base, both, both))).toEqual(texts(both));
  });

  it("repeated identical blocks around an edit: conflict, never a guess", () => {
    const repeated = [p("intro"), p("TBD"), p("TBD"), p("TBD"), p("outro")];
    // Mine drops one of the three identical blocks (which one is not knowable); theirs edits the
    // outro, so neither side is a plain copy of the base.
    const mine = [p("intro"), p("TBD"), p("TBD"), p("outro")];
    const theirs = [p("intro"), p("TBD"), p("TBD"), p("TBD"), p("outro v2")];
    const found = conflicts(repeated, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("ambiguous");
    expect(found[0]?.base.map((b) => JSON.stringify(b))).toEqual(
      texts([p("TBD"), p("TBD"), p("TBD")]),
    );
  });

  it.each([
    ["empty paragraphs", empty()],
    ["horizontal rules", rule()],
  ])("ambiguous alignment over repeated %s conflicts", (_name, filler) => {
    const repeated = [p("a"), filler, filler, p("b")];
    const mine = [p("a"), filler, p("b")];
    const theirs = [p("a"), filler, filler, p("b v2")];
    const found = conflicts(repeated, mine, theirs);
    expect(found.map((c) => c.reason)).toEqual(["ambiguous"]);
  });

  it("repeated identical blocks that nobody touches do not conflict", () => {
    const repeated = [p("a"), p("TBD"), p("TBD"), p("b")];
    const theirs = [p("a"), p("TBD"), p("TBD"), p("b v2")];
    expect(texts(clean(repeated, repeated, theirs))).toEqual(texts(theirs));
    const mine = [p("a v2"), p("TBD"), p("TBD"), p("b")];
    expect(texts(clean(repeated, mine, theirs))).toEqual(
      texts([p("a v2"), p("TBD"), p("TBD"), p("b v2")]),
    );
  });

  it("a one-sided change next to repeated blocks that stays unambiguous merges", () => {
    // Mine appends a block after the two identical ones; the alignment of the repeats is unique.
    const repeated = [p("a"), p("TBD"), p("TBD")];
    const mine = [p("a"), p("TBD"), p("TBD"), p("new")];
    const theirs = [p("a v2"), p("TBD"), p("TBD")];
    expect(texts(clean(repeated, mine, theirs))).toEqual(
      texts([p("a v2"), p("TBD"), p("TBD"), p("new")]),
    );
  });

  it("reports conflicts in document order with stable ids, and keeps the clean parts", () => {
    const wide = [p("a"), p("b"), p("c"), p("d"), p("e")];
    const mine = [p("a mine"), p("b"), p("c"), p("d"), p("e mine")];
    const theirs = [p("a theirs"), p("b"), p("c v2"), p("d"), p("e theirs")];
    const result = mergeBlocks(wide, mine, theirs);
    const found = result.hunks.filter((hunk) => hunk.kind === "conflict");
    expect(found.map((hunk) => (hunk.kind === "conflict" ? hunk.id : -1))).toEqual([0, 1]);
    const resolved = resolveMerge(result, {
      0: [p("a final")],
      1: [p("e final")],
    });
    expect(resolved.status === "resolved" ? texts(resolved.blocks) : []).toEqual(
      texts([p("a final"), p("b"), p("c v2"), p("d"), p("e final")]),
    );
  });
});

describe("resolveMerge", () => {
  it("lists the conflicts that still have no resolution", () => {
    const result = mergeBlocks([p("a")], [p("mine")], [p("theirs")]);
    const outcome = resolveMerge(result, {});
    expect(outcome).toEqual({ status: "unresolved", unresolved: [0] });
  });

  it("accepts an empty resolution (delete the block)", () => {
    const result = mergeBlocks([p("a"), p("b")], [p("a"), p("b mine")], [p("a"), p("b theirs")]);
    const outcome = resolveMerge(result, { 0: [] });
    expect(outcome.status === "resolved" ? texts(outcome.blocks) : []).toEqual(texts([p("a")]));
  });
});

describe("mergeBlocks: invariants", () => {
  // A small seeded generator keeps the cases reproducible without a property-testing dependency.
  const seeded = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  it("with one side equal to the base, the merge is the other side", () => {
    const random = seeded(7);
    for (let round = 0; round < 60; round += 1) {
      const size = 1 + Math.floor(random() * 9);
      const base = Array.from({ length: size }, (_, i) => p(`b${i}`));
      const edited = base.flatMap((block, i) => {
        const roll = random();
        if (roll < 0.2) return [];
        if (roll < 0.4) return [p(`b${i} edited`)];
        if (roll < 0.5) return [block, p(`new${round}-${i}`)];
        return [block];
      });
      expect(texts(clean(base, edited, base))).toEqual(texts(edited));
      expect(texts(clean(base, base, edited))).toEqual(texts(edited));
      expect(texts(clean(base, edited, edited))).toEqual(texts(edited));
    }
  });

  it("edits to disjoint, separated blocks always merge to both edits", () => {
    const random = seeded(99);
    for (let round = 0; round < 60; round += 1) {
      const size = 4 + Math.floor(random() * 8);
      const base = Array.from({ length: size }, (_, i) => p(`b${i}`));
      const mine = base.map((block, i) =>
        i % 3 === 0 && random() < 0.7 ? p(`b${i} mine`) : block,
      );
      const theirs = base.map((block, i) =>
        i % 3 === 1 && random() < 0.7 ? p(`b${i} theirs`) : block,
      );
      const expected = base.map((block, i) => {
        const m = mine[i] as Block;
        const t = theirs[i] as Block;
        return canonicalBlock(m) !== canonicalBlock(block) ? m : t;
      });
      expect(texts(clean(base, mine, theirs))).toEqual(texts(expected));
    }
  });

  it("is deterministic: the same input gives the same hunks", () => {
    const base = [p("a"), p("TBD"), p("TBD"), p("b")];
    const mine = [p("a"), p("TBD"), p("b mine")];
    const theirs = [p("a theirs"), p("TBD"), p("TBD"), p("b")];
    expect(JSON.stringify(mergeBlocks(base, mine, theirs))).toBe(
      JSON.stringify(mergeBlocks(base, mine, theirs)),
    );
  });

  it("falls back to one ambiguous conflict when the documents are too large to align", () => {
    const base = Array.from({ length: 2600 }, (_, i) => p(`b${i}`));
    const mine = base.map((b, i) => (i % 2 === 0 ? p(`m${i}`) : b));
    const theirs = base.map((b, i) => (i % 2 === 1 ? p(`t${i}`) : b));
    const found = conflicts(base, mine, theirs);
    expect(found).toHaveLength(1);
    expect(found[0]?.reason).toBe("ambiguous");
  });
});

describe("mergeDocuments", () => {
  it("merges ProseMirror documents and keeps an empty result a valid document", () => {
    const base = doc(p("a"));
    const merged = mergeDocuments(base, doc(), base);
    expect(merged.status).toBe("clean");
    if (merged.status === "clean") {
      expect(merged.content).toEqual(doc(empty()));
    }
  });

  it("reports conflicts with the block hunks", () => {
    const merged = mergeDocuments(doc(p("a")), doc(p("mine")), doc(p("theirs")));
    expect(merged.status).toBe("conflict");
  });

  it("treats a missing content array as an empty document", () => {
    const merged = mergeDocuments({ type: "doc" }, doc(p("mine")), { type: "doc" });
    expect(merged.status === "clean" ? merged.content : null).toEqual(doc(p("mine")));
  });
});
