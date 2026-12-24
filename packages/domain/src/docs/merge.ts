// The deterministic 3-way merge of an offline doc edit (Layer 7.3, Decision 10 of the docs bank).
//
// A document is its list of top-level ProseMirror blocks. `base` is the body the member started
// from, `mine` their offline edit, `theirs` the body the server holds now. The merge aligns
// `base` with each side by longest common subsequence (LCS) over canonical blocks, turns every
// side into change regions on the base, and groups the regions of the two sides that touch the
// same part of the base:
//
//   - a group only one side touched merges cleanly;
//   - a group both sides touched merges cleanly only when both made the same change;
//   - anything else is a conflict the member resolves: both modified, one deleted while the other
//     modified (a section moved on one side and edited on the other is one such conflict), or both
//     inserted different blocks at the same anchor;
//   - a region whose alignment is not unique (repeated identical blocks such as empty paragraphs,
//     `---` or `TBD`: the LCS has several optimal alignments) is a conflict too, because choosing
//     one would be a guess. A side that equals `base` or `theirs` never needs a guess and is
//     taken as it is.
//
// Pure: no I/O, no randomness; the same input always gives the same hunks.

export type Block = Record<string, unknown>;

/** Why a hunk needs a decision. */
export type ConflictReason = "modify-modify" | "delete-modify" | "insert-insert" | "ambiguous";

export type StableOrigin = "unchanged" | "mine" | "theirs" | "both";

export type MergeHunk =
  /** Blocks nobody has to decide on (unchanged, or changed by one side / identically by both). */
  | {
      kind: "stable";
      origin: StableOrigin;
      blocks: Block[];
      /** Base blocks deleted by one side (or both) when `blocks` is empty. */
      deleted?: Block[];
    }
  | {
      kind: "conflict";
      /** 0-based, in document order. The key of this hunk's resolution. */
      id: number;
      reason: ConflictReason;
      base: Block[];
      mine: Block[];
      theirs: Block[];
    };

export type MergeResult = { hunks: MergeHunk[]; conflictCount: number };

export type ResolveOutcome =
  | { status: "resolved"; blocks: Block[] }
  | { status: "unresolved"; unresolved: number[] };

/** Past this many cells in the alignment table the merge does not try: it asks for a decision. */
export const MAX_ALIGNMENT_CELLS = 4_000_000;

/** The same block always gives the same string, whatever the key order of its JSON. */
export function canonicalBlock(block: unknown): string {
  return JSON.stringify(block, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

type Region = {
  side: "mine" | "theirs";
  /** Base blocks `[bs, be)` the region replaces; empty for a pure insertion at point `bs`. */
  bs: number;
  be: number;
  repl: Block[];
  ambiguous: boolean;
};

type Alignment = { regions: Region[] } | "too-large";

function align(
  side: "mine" | "theirs",
  baseIds: number[],
  sideIds: number[],
  sideBlocks: Block[],
): Alignment {
  const n = baseIds.length;
  const m = sideIds.length;
  if ((n + 1) * (m + 1) > MAX_ALIGNMENT_CELLS) return "too-large";
  const width = m + 1;
  // F[i][j]: LCS of base[0..i) and side[0..j). G[i][j]: LCS of base[i..) and side[j..).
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

  // A pair (i, j) is on an optimal alignment when matching it still reaches the optimum.
  const candidates: number[][] = Array.from({ length: n }, () => []);
  const sideTouched = Array.from({ length: m }, () => false);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < m; j += 1) {
      if (
        baseIds[i] === sideIds[j] &&
        (F[i * width + j] as number) + 1 + (G[(i + 1) * width + j + 1] as number) === total
      ) {
        (candidates[i] as number[]).push(j);
        sideTouched[j] = true;
      }
    }
  }
  // A base block can stay unmatched in some optimal alignment when skipping it loses nothing.
  const skippable = (i: number): boolean => {
    for (let j = 0; j <= m; j += 1) {
      if ((F[i * width + j] as number) + (G[(i + 1) * width + j] as number) === total) return true;
    }
    return false;
  };
  // Stable: matched to the same block in every optimal alignment. Those are the anchors.
  const stableSide = Array.from({ length: n }, () => -1);
  const ambiguousBase = Array.from({ length: n }, () => false);
  const ambiguousSide = sideTouched.slice();
  for (let i = 0; i < n; i += 1) {
    const found = candidates[i] as number[];
    if (found.length === 0) continue;
    if (found.length === 1 && !skippable(i)) {
      stableSide[i] = found[0] as number;
      ambiguousSide[found[0] as number] = false;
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
    for (let i = bs; i < nextBase; i += 1) ambiguous ||= ambiguousBase[i] as boolean;
    for (let j = ss; j < nextSide; j += 1) ambiguous ||= ambiguousSide[j] as boolean;
    regions.push({ side, bs, be: nextBase, repl: sideBlocks.slice(ss, nextSide), ambiguous });
  };
  for (let i = 0; i < n; i += 1) {
    const j = stableSide[i] as number;
    if (j < 0) continue;
    close(i, j);
    prevBase = i;
    prevSide = j;
  }
  close(n, m);
  return { regions };
}

type Interval = { start: number; end: number };

function overlaps(a: Interval, b: Interval): boolean {
  const aEmpty = a.start === a.end;
  const bEmpty = b.start === b.end;
  if (aEmpty && bEmpty) return a.start === b.start;
  if (aEmpty) return b.start < a.start && a.start < b.end;
  if (bEmpty) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** Applies the regions of one side, sorted by position, over `base[start..end)`. */
function applyRegions(base: Block[], start: number, end: number, regions: Region[]): Block[] {
  const out: Block[] = [];
  let cursor = start;
  for (const region of [...regions].sort((a, b) => a.bs - b.bs || a.be - b.be)) {
    out.push(...base.slice(cursor, region.bs), ...region.repl);
    cursor = region.be;
  }
  out.push(...base.slice(cursor, end));
  return out;
}

const sameBlocks = (a: Block[], b: Block[]) =>
  a.length === b.length && a.every((block, i) => canonicalBlock(block) === canonicalBlock(b[i]));

function allBlocksStable(base: Block[], mine: Block[], theirs: Block[]): MergeResult {
  return {
    hunks: [{ kind: "conflict", id: 0, reason: "ambiguous", base, mine, theirs }],
    conflictCount: 1,
  };
}

function pushStable(hunks: MergeHunk[], blocks: Block[], origin: StableOrigin, deleted?: Block[]) {
  if (blocks.length === 0) {
    if (deleted === undefined || deleted.length === 0) return;
    const last = hunks[hunks.length - 1];
    if (
      last?.kind === "stable" &&
      last.origin === origin &&
      last.blocks.length === 0 &&
      last.deleted !== undefined
    ) {
      last.deleted.push(...deleted);
    } else {
      hunks.push({ kind: "stable", origin, blocks: [], deleted: [...deleted] });
    }
    return;
  }
  const last = hunks[hunks.length - 1];
  if (last?.kind === "stable" && last.origin === origin && last.blocks.length > 0) {
    last.blocks.push(...blocks);
  } else {
    hunks.push({ kind: "stable", origin, blocks: [...blocks] });
  }
}

function alignSingleSide(
  base: Block[],
  sideBlocks: Block[],
  origin: Exclude<StableOrigin, "unchanged">,
): MergeResult {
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
  const baseIds = base.map(idOf);
  const sideIds = sideBlocks.map(idOf);
  const shortest = Math.min(baseIds.length, sideIds.length);
  let head = 0;
  while (head < shortest && baseIds[head] === sideIds[head]) head += 1;
  let tail = 0;
  while (tail < shortest - head && baseIds.at(-1 - tail) === sideIds.at(-1 - tail)) tail += 1;
  const baseEnd = base.length - tail;
  const sideEnd = sideBlocks.length - tail;
  const changedSide = sideBlocks.slice(head, sideEnd);

  const hunks: MergeHunk[] = [];
  pushStable(hunks, sideBlocks.slice(0, head), "unchanged");
  const alignment = align(
    origin === "theirs" ? "theirs" : "mine",
    baseIds.slice(head, baseEnd),
    sideIds.slice(head, sideEnd),
    changedSide,
  );
  if (alignment === "too-large") {
    pushStable(hunks, changedSide, origin);
    pushStable(hunks, sideBlocks.slice(sideEnd), "unchanged");
    return { hunks, conflictCount: 0 };
  }
  let cursorBase = head;
  let cursorSide = head;
  for (const region of alignment.regions) {
    const start = head + region.bs;
    const end = head + region.be;
    const unchangedLen = start - cursorBase;
    if (unchangedLen > 0) {
      pushStable(hunks, sideBlocks.slice(cursorSide, cursorSide + unchangedLen), "unchanged");
    }
    pushStable(
      hunks,
      region.repl,
      origin,
      region.repl.length === 0 ? base.slice(start, end) : undefined,
    );
    cursorBase = end;
    cursorSide += unchangedLen + region.repl.length;
  }
  if (cursorSide < sideBlocks.length) {
    pushStable(hunks, sideBlocks.slice(cursorSide), "unchanged");
  }
  return { hunks, conflictCount: 0 };
}

/**
 * Merges the top-level blocks of three versions of one document. See the file header for the
 * rules; the result lists, in document order, the blocks that need no decision and the conflicts
 * that do.
 */
export function mergeBlocks(base: Block[], mine: Block[], theirs: Block[]): MergeResult {
  const mineUnchanged = sameBlocks(mine, base);
  const theirsUnchanged = sameBlocks(theirs, base);
  if (mineUnchanged && theirsUnchanged) {
    return { hunks: stableHunks(theirs, "unchanged"), conflictCount: 0 };
  }
  if (mineUnchanged) return alignSingleSide(base, theirs, "theirs");
  if (theirsUnchanged) return alignSingleSide(base, mine, "mine");
  if (sameBlocks(mine, theirs)) return alignSingleSide(base, theirs, "both");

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
  const baseIds = base.map(idOf);
  const mineAlignment = align("mine", baseIds, mine.map(idOf), mine);
  const theirsAlignment = align("theirs", baseIds, theirs.map(idOf), theirs);
  if (mineAlignment === "too-large" || theirsAlignment === "too-large") {
    return allBlocksStable(base, mine, theirs);
  }
  const regions = [...mineAlignment.regions, ...theirsAlignment.regions];

  // Groups: regions that touch the same part of the base, closed under overlap. A block that one
  // side deleted in one region and inserted in another (a move) ties the two regions together, so
  // the move is decided as one unit.
  const parent = regions.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    parent[index] = root;
    return root;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  };
  const baseCounts = new Map<string, number>();
  for (const block of base) {
    const key = canonicalBlock(block);
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }
  for (const side of ["mine", "theirs"] as const) {
    const own = regions.flatMap((region, index) =>
      region.side === side ? [{ region, index }] : [],
    );
    const removedBy = new Map<string, number>();
    for (const { region, index } of own) {
      for (const block of base.slice(region.bs, region.be)) {
        removedBy.set(canonicalBlock(block), index);
      }
    }
    for (const { region, index } of own) {
      for (const block of region.repl) {
        const key = canonicalBlock(block);
        const from = removedBy.get(key);
        if (from !== undefined && from !== index && baseCounts.get(key) === 1) union(from, index);
      }
    }
  }
  const intervalOf = (members: number[]): Interval => ({
    start: Math.min(...members.map((index) => (regions[index] as Region).bs)),
    end: Math.max(...members.map((index) => (regions[index] as Region).be)),
  });
  // A moved block widens its group to the span between its two ends, which hides the insertion
  // point at one end: two inserts at the same anchor still collide, so compare the regions too.
  const touchesAnchor = (first: number[], second: number[]): boolean =>
    first.some((left) =>
      second.some((right) => {
        const l = regions[left] as Region;
        const r = regions[right] as Region;
        return overlaps({ start: l.bs, end: l.be }, { start: r.bs, end: r.be });
      }),
    );
  const membersOf = (): Map<number, number[]> => {
    const groups = new Map<number, number[]>();
    regions.forEach((_, index) => {
      const root = find(index);
      groups.set(root, [...(groups.get(root) ?? []), index]);
    });
    return groups;
  };
  for (let changed = true; changed; ) {
    changed = false;
    const groups = [...membersOf().entries()];
    for (let a = 0; a < groups.length; a += 1) {
      for (let b = a + 1; b < groups.length; b += 1) {
        const first = groups[a] as [number, number[]];
        const second = groups[b] as [number, number[]];
        if (
          find(first[0]) !== find(second[0]) &&
          (overlaps(intervalOf(first[1]), intervalOf(second[1])) ||
            touchesAnchor(first[1], second[1]))
        ) {
          union(first[0], second[0]);
          changed = true;
        }
      }
    }
  }

  type Group = { interval: Interval; members: Region[] };
  const groups: Group[] = [...membersOf().values()]
    .map((members) => ({
      interval: intervalOf(members),
      members: members.map((index) => regions[index] as Region),
    }))
    .sort((a, b) => a.interval.start - b.interval.start || a.interval.end - b.interval.end);

  const hunks: MergeHunk[] = [];
  let cursor = 0;
  let nextId = 0;
  for (const group of groups) {
    const { start, end } = group.interval;
    pushStable(hunks, base.slice(cursor, start), "unchanged");
    cursor = Math.max(cursor, end);
    const mineRegions = group.members.filter((region) => region.side === "mine");
    const theirsRegions = group.members.filter((region) => region.side === "theirs");
    const mineBlocks = applyRegions(base, start, end, mineRegions);
    const theirsBlocks = applyRegions(base, start, end, theirsRegions);
    const ambiguous = group.members.some((region) => region.ambiguous);
    if (mineRegions.length === 0 || theirsRegions.length === 0) {
      // One side only: its change lands, unless its alignment was a guess.
      if (!ambiguous) {
        const chosen = mineRegions.length === 0 ? theirsBlocks : mineBlocks;
        const origin: StableOrigin = mineRegions.length === 0 ? "theirs" : "mine";
        pushStable(hunks, chosen, origin, chosen.length === 0 ? base.slice(start, end) : undefined);
        continue;
      }
    } else if (sameBlocks(mineBlocks, theirsBlocks)) {
      pushStable(
        hunks,
        mineBlocks,
        "both",
        mineBlocks.length === 0 ? base.slice(start, end) : undefined,
      );
      continue;
    }
    hunks.push({
      kind: "conflict",
      id: nextId,
      reason: reasonOf(group.members, start, end),
      base: base.slice(start, end),
      mine: mineBlocks,
      theirs: theirsBlocks,
    });
    nextId += 1;
  }
  pushStable(hunks, base.slice(cursor), "unchanged");
  return { hunks, conflictCount: nextId };
}

function reasonOf(members: Region[], start: number, end: number): ConflictReason {
  if (members.some((region) => region.ambiguous)) return "ambiguous";
  if (start === end) return "insert-insert";
  const pureDelete = (region: Region) => region.bs < region.be && region.repl.length === 0;
  for (const side of ["mine", "theirs"] as const) {
    const own = members.filter((region) => region.side === side);
    const other = members.filter((region) => region.side !== side);
    if (own.some(pureDelete) && other.some((region) => region.repl.length > 0)) {
      return "delete-modify";
    }
  }
  return "modify-modify";
}

function stableHunks(blocks: Block[], origin: StableOrigin): MergeHunk[] {
  return blocks.length === 0 ? [] : [{ kind: "stable", origin, blocks: [...blocks] }];
}

/**
 * The merged blocks once every conflict has a resolution (the blocks the member kept, edited or
 * accepted from the resolver; an empty list deletes the hunk). Conflicts without one are listed.
 */
export function resolveMerge(
  result: MergeResult,
  resolutions: Readonly<Record<number, Block[]>>,
): ResolveOutcome {
  const unresolved: number[] = [];
  const blocks: Block[] = [];
  for (const hunk of result.hunks) {
    if (hunk.kind === "stable") {
      blocks.push(...hunk.blocks);
      continue;
    }
    const chosen = resolutions[hunk.id];
    if (chosen === undefined) unresolved.push(hunk.id);
    else blocks.push(...chosen);
  }
  return unresolved.length > 0
    ? { status: "unresolved", unresolved }
    : { status: "resolved", blocks };
}

/** A ProseMirror document node: always holds at least one block. */
export type DocNode = { type: string; content?: Block[]; [key: string]: unknown };

/** The document of a block list; an empty list is the one empty paragraph a blank doc holds. */
export function docOfBlocks(blocks: Block[]): DocNode {
  return { type: "doc", content: blocks.length === 0 ? [{ type: "paragraph" }] : blocks };
}

export function blocksOfDoc(doc: unknown): Block[] {
  const content = (doc as { content?: unknown } | null)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

export type DocumentMerge =
  | { status: "clean"; content: DocNode }
  | { status: "conflict"; result: MergeResult };

/** {@link mergeBlocks} over three ProseMirror `doc` nodes. */
export function mergeDocuments(base: unknown, mine: unknown, theirs: unknown): DocumentMerge {
  const result = mergeBlocks(blocksOfDoc(base), blocksOfDoc(mine), blocksOfDoc(theirs));
  if (result.conflictCount > 0) return { status: "conflict", result };
  const outcome = resolveMerge(result, {});
  return {
    status: "clean",
    content: docOfBlocks(outcome.status === "resolved" ? outcome.blocks : []),
  };
}
