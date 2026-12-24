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

function legacyMergeAndResolve(
  base: Block[],
  mine: Block[],
  theirs: Block[],
  pick: (conflictId: number, hunk: { base: Block[]; mine: Block[]; theirs: Block[] }) => Block[],
): { conflictCount: number; blocks: Block[] } {
  const same = (a: Block[], b: Block[]) =>
    a.length === b.length && a.every((block, i) => canonicalBlock(block) === canonicalBlock(b[i]));
  if (same(mine, base) || same(mine, theirs)) return { conflictCount: 0, blocks: [...theirs] };
  if (same(theirs, base)) return { conflictCount: 0, blocks: [...mine] };

  type Region = {
    side: "mine" | "theirs";
    bs: number;
    be: number;
    repl: Block[];
    ambiguous: boolean;
  };
  const ids = new Map<string, number>();
  const idOf = (block: Block) => {
    const key = canonicalBlock(block);
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    return id;
  };
  const alignSide = (
    side: "mine" | "theirs",
    baseIds: number[],
    sideIds: number[],
    sideBlocks: Block[],
  ): Region[] => {
    const n = baseIds.length;
    const m = sideIds.length;
    const width = m + 1;
    const F = new Int32Array((n + 1) * width);
    const G = new Int32Array((n + 1) * width);
    for (let i = 1; i <= n; i += 1) {
      for (let j = 1; j <= m; j += 1) {
        F[i * width + j] =
          baseIds[i - 1] === sideIds[j - 1]
            ? (F[(i - 1) * width + j - 1] as number) + 1
            : Math.max(F[(i - 1) * width + j] as number, F[i * width + j - 1] as number);
      }
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        G[i * width + j] =
          baseIds[i] === sideIds[j]
            ? (G[(i + 1) * width + j + 1] as number) + 1
            : Math.max(G[(i + 1) * width + j] as number, G[i * width + j + 1] as number);
      }
    }
    const total = F[n * width + m] as number;
    const candidates: number[][] = Array.from({ length: n }, () => []);
    const sideTouched = Array.from({ length: m }, () => false);
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < m; j += 1) {
        if (
          baseIds[i] === sideIds[j] &&
          (F[i * width + j] as number) + 1 + (G[(i + 1) * width + j + 1] as number) === total
        ) {
          candidates[i]!.push(j);
          sideTouched[j] = true;
        }
      }
    }
    const skippable = (i: number) => {
      for (let j = 0; j <= m; j += 1) {
        if ((F[i * width + j] as number) + (G[(i + 1) * width + j] as number) === total)
          return true;
      }
      return false;
    };
    const stableSide = Array.from({ length: n }, () => -1);
    const ambiguousBase = Array.from({ length: n }, () => false);
    const ambiguousSide = sideTouched.slice();
    for (let i = 0; i < n; i += 1) {
      const found = candidates[i]!;
      if (found.length === 0) continue;
      if (found.length === 1 && !skippable(i)) {
        stableSide[i] = found[0]!;
        ambiguousSide[found[0]!] = false;
      } else {
        ambiguousBase[i] = true;
      }
    }
    const regions: Region[] = [];
    let prevBase = -1;
    let prevSide = -1;
    const close = (nextBase: number, nextSide: number) => {
      const bs = prevBase + 1;
      const ss = prevSide + 1;
      if (bs === nextBase && ss === nextSide) return;
      let ambiguous = false;
      for (let i = bs; i < nextBase; i += 1) ambiguous ||= ambiguousBase[i]!;
      for (let j = ss; j < nextSide; j += 1) ambiguous ||= ambiguousSide[j]!;
      regions.push({ side, bs, be: nextBase, repl: sideBlocks.slice(ss, nextSide), ambiguous });
    };
    for (let i = 0; i < n; i += 1) {
      const j = stableSide[i]!;
      if (j < 0) continue;
      close(i, j);
      prevBase = i;
      prevSide = j;
    }
    close(n, m);
    return regions;
  };
  const baseIds = base.map(idOf);
  const regions = [
    ...alignSide("mine", baseIds, mine.map(idOf), mine),
    ...alignSide("theirs", baseIds, theirs.map(idOf), theirs),
  ];
  const parent = regions.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r]!;
    parent[i] = r;
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const baseCounts = new Map<string, number>();
  for (const block of base)
    baseCounts.set(canonicalBlock(block), (baseCounts.get(canonicalBlock(block)) ?? 0) + 1);
  for (const side of ["mine", "theirs"] as const) {
    const own = regions.flatMap((region, index) =>
      region.side === side ? [{ region, index }] : [],
    );
    const removedBy = new Map<string, number>();
    for (const { region, index } of own) {
      for (const block of base.slice(region.bs, region.be))
        removedBy.set(canonicalBlock(block), index);
    }
    for (const { region, index } of own) {
      for (const block of region.repl) {
        const key = canonicalBlock(block);
        const from = removedBy.get(key);
        if (from !== undefined && from !== index && baseCounts.get(key) === 1) union(from, index);
      }
    }
  }
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => {
    if (a.start === a.end && b.start === b.end) return a.start === b.start;
    if (a.start === a.end) return b.start < a.start && a.start < b.end;
    if (b.start === b.end) return a.start < b.start && b.start < a.end;
    return a.start < b.end && b.start < a.end;
  };
  const intervalOf = (members: number[]) => ({
    start: Math.min(...members.map((i) => regions[i]!.bs)),
    end: Math.max(...members.map((i) => regions[i]!.be)),
  });
  const touchesAnchor = (first: number[], second: number[]) =>
    first.some((l) =>
      second.some((r) =>
        overlaps(
          { start: regions[l]!.bs, end: regions[l]!.be },
          { start: regions[r]!.bs, end: regions[r]!.be },
        ),
      ),
    );
  const membersOf = () => {
    const map = new Map<number, number[]>();
    regions.forEach((_, i) => {
      const r = find(i);
      map.set(r, [...(map.get(r) ?? []), i]);
    });
    return map;
  };
  for (let changed = true; changed; ) {
    changed = false;
    const entries = [...membersOf().entries()];
    for (let a = 0; a < entries.length; a += 1) {
      for (let b = a + 1; b < entries.length; b += 1) {
        if (
          find(entries[a]![0]) !== find(entries[b]![0]) &&
          (overlaps(intervalOf(entries[a]![1]), intervalOf(entries[b]![1])) ||
            touchesAnchor(entries[a]![1], entries[b]![1]))
        ) {
          union(entries[a]![0], entries[b]![0]);
          changed = true;
        }
      }
    }
  }
  const apply = (start: number, end: number, list: Region[]) => {
    const out: Block[] = [];
    let cursor = start;
    for (const region of [...list].sort((a, b) => a.bs - b.bs || a.be - b.be)) {
      out.push(...base.slice(cursor, region.bs), ...region.repl);
      cursor = region.be;
    }
    out.push(...base.slice(cursor, end));
    return out;
  };
  const groups = [...membersOf().values()]
    .map((m) => ({ interval: intervalOf(m), members: m.map((i) => regions[i]!) }))
    .sort((a, b) => a.interval.start - b.interval.start || a.interval.end - b.interval.end);
  const out: Block[] = [];
  let cursor = 0;
  let nextId = 0;
  for (const group of groups) {
    const { start, end } = group.interval;
    out.push(...base.slice(cursor, start));
    cursor = Math.max(cursor, end);
    const mineRegions = group.members.filter((r) => r.side === "mine");
    const theirsRegions = group.members.filter((r) => r.side === "theirs");
    const mineBlocks = apply(start, end, mineRegions);
    const theirsBlocks = apply(start, end, theirsRegions);
    const ambiguous = group.members.some((r) => r.ambiguous);
    if ((mineRegions.length === 0 || theirsRegions.length === 0) && !ambiguous) {
      out.push(...(mineRegions.length === 0 ? theirsBlocks : mineBlocks));
      continue;
    }
    if (mineRegions.length > 0 && theirsRegions.length > 0 && same(mineBlocks, theirsBlocks)) {
      out.push(...mineBlocks);
      continue;
    }
    out.push(
      ...pick(nextId, { base: base.slice(start, end), mine: mineBlocks, theirs: theirsBlocks }),
    );
    nextId += 1;
  }
  out.push(...base.slice(cursor));
  return { conflictCount: nextId, blocks: out };
}

describe("mergeBlocks: stable origins and deletions", () => {
  const base = [h("Plan"), p("alpha"), p("beta"), p("gamma")];

  it("marks untouched blocks as unchanged and one-sided edits with their origin", () => {
    const mine = [h("Plan"), p("alpha v2"), p("beta"), p("gamma")];
    const theirs = [h("Plan"), p("alpha"), p("beta"), p("gamma v2")];
    const result = mergeBlocks(base, mine, theirs);
    expect(result.conflictCount).toBe(0);
    expect(
      result.hunks.map((hunk) =>
        hunk.kind === "stable" ? { origin: hunk.origin, count: hunk.blocks.length } : "conflict",
      ),
    ).toEqual([
      { origin: "unchanged", count: 1 },
      { origin: "mine", count: 1 },
      { origin: "unchanged", count: 1 },
      { origin: "theirs", count: 1 },
    ]);
  });

  it("aligns even when one side equals base so only changed blocks are marked", () => {
    const mine = [h("Plan"), p("alpha"), p("beta edited"), p("gamma"), p("added")];
    const result = mergeBlocks(base, mine, base);
    expect(result.conflictCount).toBe(0);
    expect(
      result.hunks.map((hunk) =>
        hunk.kind === "stable" ? { origin: hunk.origin, blocks: texts(hunk.blocks) } : "conflict",
      ),
    ).toEqual([
      { origin: "unchanged", blocks: texts([h("Plan"), p("alpha")]) },
      { origin: "mine", blocks: texts([p("beta edited")]) },
      { origin: "unchanged", blocks: texts([p("gamma")]) },
      { origin: "mine", blocks: texts([p("added")]) },
    ]);

    const theirsOnly = mergeBlocks(base, base, mine);
    expect(theirsOnly.conflictCount).toBe(0);
    expect(
      theirsOnly.hunks.map((hunk) => (hunk.kind === "stable" ? hunk.origin : "conflict")),
    ).toEqual(["unchanged", "theirs", "unchanged", "theirs"]);
  });

  it("marks only the changed block of a one-sided edit in a document too large to align whole", () => {
    const large = Array.from({ length: 3_000 }, (_, i) => p(`line ${i}`));
    const edited = large.with(1_500, p("edited"));
    for (const [mine, theirs, origin] of [
      [edited, large, "mine"],
      [large, edited, "theirs"],
      [edited, edited, "both"],
    ] as const) {
      const { hunks, conflictCount } = mergeBlocks(large, mine, theirs);
      expect(conflictCount).toBe(0);
      expect(
        hunks.map((hunk) =>
          hunk.kind === "stable" ? [hunk.origin, hunk.blocks.length] : "conflict",
        ),
      ).toEqual([
        ["unchanged", 1_500],
        [origin, 1],
        ["unchanged", 1_499],
      ]);
    }
  });

  it("marks identical edits by both sides as both", () => {
    const both = [h("Plan"), p("alpha"), p("beta shared"), p("gamma")];
    const result = mergeBlocks(base, both, both);
    expect(result.conflictCount).toBe(0);
    expect(
      result.hunks.map((hunk) =>
        hunk.kind === "stable" ? { origin: hunk.origin, count: hunk.blocks.length } : "conflict",
      ),
    ).toEqual([
      { origin: "unchanged", count: 2 },
      { origin: "both", count: 1 },
      { origin: "unchanged", count: 1 },
    ]);
  });

  it("keeps deleted blocks on empty stable hunks without changing resolveMerge output", () => {
    const mine = [h("Plan"), p("alpha"), p("gamma")];
    const result = mergeBlocks(base, mine, base);
    expect(result.conflictCount).toBe(0);
    const deletedHunk = result.hunks.find(
      (hunk) => hunk.kind === "stable" && hunk.blocks.length === 0,
    );
    expect(deletedHunk).toEqual({
      kind: "stable",
      origin: "mine",
      blocks: [],
      deleted: [p("beta")],
    });
    const resolved = resolveMerge(result, {});
    expect(resolved.status === "resolved" ? texts(resolved.blocks) : []).toEqual(texts(mine));

    const theirsDeleted = mergeBlocks(
      base,
      [h("Plan"), p("alpha v2"), p("beta"), p("gamma")],
      [h("Plan"), p("alpha"), p("gamma")],
    );
    const theirsDelHunk = theirsDeleted.hunks.find(
      (hunk) => hunk.kind === "stable" && hunk.blocks.length === 0,
    );
    expect(theirsDelHunk).toEqual({
      kind: "stable",
      origin: "theirs",
      blocks: [],
      deleted: [p("beta")],
    });
  });

  it("produces byte-identical resolveMerge output across randomized three-way cases", () => {
    let seed = 4242;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const mutate = (src: Block[], tag: string) =>
      src.flatMap((block, i) => {
        const roll = random();
        if (roll < 0.15) return [];
        if (roll < 0.3) return [p(`${tag}-${i}`)];
        if (roll < 0.42) return [block, p(`${tag}-ins-${i}`)];
        return [block];
      });

    for (let round = 0; round < 120; round += 1) {
      const size = Math.floor(random() * 10);
      const b = Array.from({ length: size }, (_, i) => (random() < 0.2 ? p("TBD") : p(`b${i}`)));
      const mode = round % 5;
      const m = mode === 0 ? b : mutate(b, `m${round}`);
      const t = mode === 1 ? b : mode === 2 ? m : mutate(b, `t${round}`);

      const result = mergeBlocks(b, m, t);
      const pick = (_id: number, hunk: { base: Block[]; mine: Block[]; theirs: Block[] }) =>
        round % 3 === 0
          ? hunk.mine
          : round % 3 === 1
            ? hunk.theirs
            : [...hunk.theirs, ...hunk.mine];
      const resolutions: Record<number, Block[]> = {};
      for (const hunk of result.hunks) {
        if (hunk.kind === "conflict") resolutions[hunk.id] = pick(hunk.id, hunk);
      }
      const outcome = resolveMerge(result, resolutions);
      expect(outcome.status).toBe("resolved");
      const expected = legacyMergeAndResolve(b, m, t, pick);
      expect(result.conflictCount).toBe(expected.conflictCount);
      expect(JSON.stringify(outcome.status === "resolved" ? outcome.blocks : null)).toBe(
        JSON.stringify(expected.blocks),
      );
    }
  });
});
