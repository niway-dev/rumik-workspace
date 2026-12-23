import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";

/**
 * The most blocks (deleted plus inserted) the alignment looks for. Past it, the whole changed span
 * is one replacement. The search takes time in the length of the span times the number of changed
 * blocks, and memory in the square of that number (16 MB at this cap), so the length of a document
 * with few changes costs next to nothing.
 */
export const MAX_DIFF_EDITS = 2_000;

/** Blocks `[from, to)` of the current span become blocks `[nextFrom, nextTo)` of the target span. */
type Region = { from: number; to: number; nextFrom: number; nextTo: number };

/**
 * The index pairs of the blocks `a` and `b` share on a shortest edit script, in order (Myers, "An
 * O(ND) difference algorithm"). `null` when that script is longer than {@link MAX_DIFF_EDITS}.
 */
function commonPairs(a: number[], b: number[]): [number, number][] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_DIFF_EDITS);
  const offset = max + 1;
  // v[offset + k]: how far into `a` the furthest path on diagonal k = x - y has got.
  const v = new Int32Array(2 * max + 3);
  const at = (row: Int32Array, index: number) => row[index] as number;
  // trace[d]: diagonals -d..d of `v` after the paths of d edits.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && at(v, offset + k - 1) < at(v, offset + k + 1));
      let x = down ? at(v, offset + k + 1) : at(v, offset + k - 1) + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x += 1;
      v[offset + k] = x;
      if (x >= n && x - k >= m) return backtrack(trace, n, m);
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  return null;
}

/** Walks the edit script back from `(n, m)`, collecting the blocks it kept. */
function backtrack(trace: Int32Array[], n: number, m: number): [number, number][] {
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  const keep = (start: number) => {
    while (x > start) pairs.push([(x -= 1), (y -= 1)]);
  };
  for (let d = trace.length; d > 0; d -= 1) {
    // `previous` holds diagonals -(d - 1)..(d - 1), so diagonal k is at k + d - 1.
    const previous = trace[d - 1] as Int32Array;
    const reach = (k: number) => previous[k + d - 1] as number;
    const k = x - y;
    const down = k === -d || (k !== d && reach(k - 1) < reach(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = reach(fromK);
    keep(down ? fromX : fromX + 1);
    x = fromX;
    y = fromX - fromK;
  }
  keep(0);
  return pairs.reverse();
}

/** The regions that differ between two block lists, in document order. */
function changedRegions(current: Node[], next: Node[]): Region[] {
  // Equal blocks get one number, so the search compares integers, not subtrees.
  const ids = new Map<string, number>();
  const idOf = (block: Node): number => {
    const key = JSON.stringify(block.toJSON());
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const pairs = commonPairs(current.map(idOf), next.map(idOf)) ?? [];
  const regions: Region[] = [];
  let from = 0;
  let nextFrom = 0;
  // The ends of both spans close the last region.
  for (const [to, nextTo] of [...pairs, [current.length, next.length] as const]) {
    if (to > from || nextTo > nextFrom) regions.push({ from, to, nextFrom, nextTo });
    from = to + 1;
    nextFrom = nextTo + 1;
  }
  return regions;
}

/** `offsets[i]` is the position of the top-level block `i`; the last entry is the document's end. */
function blockOffsets(doc: Node): number[] {
  const offsets = [0];
  doc.forEach((block) => offsets.push((offsets.at(-1) as number) + block.nodeSize));
  return offsets;
}

/**
 * The block-level replacements that turn `current` into `next`: the unchanged top-level blocks are
 * aligned (a shortest edit script) and only the regions between them are replaced, one step per region. A concurrent
 * editor's unconfirmed steps inside an untouched block then rebase over it, even between two changed
 * regions, where a single replacement from the first change to the last would drop them. The steps
 * go from the last region to the first, so the positions of the earlier ones never move. `null` when
 * the two are equal. Pure and DOM-free: the Convex isolate (`transform` of an active OT session) and
 * the browser (the solo -> OT handover replay) both use it.
 */
export function docDiffTransform(current: Node, next: Node): Transform | null {
  if (current.eq(next)) return null;
  let start = 0;
  const limit = Math.min(current.childCount, next.childCount);
  while (start < limit && current.child(start).eq(next.child(start))) start += 1;
  let endCurrent = current.childCount;
  let endNext = next.childCount;
  while (
    endCurrent > start &&
    endNext > start &&
    current.child(endCurrent - 1).eq(next.child(endNext - 1))
  ) {
    endCurrent -= 1;
    endNext -= 1;
  }
  const span = (doc: Node, end: number): Node[] =>
    Array.from({ length: end - start }, (_, index) => doc.child(start + index));
  const currentAt = blockOffsets(current);
  const nextAt = blockOffsets(next);
  const regions = changedRegions(span(current, endCurrent), span(next, endNext));
  const tr = new Transform(current);
  for (const region of regions.reverse()) {
    tr.replaceWith(
      currentAt[start + region.from] as number,
      currentAt[start + region.to] as number,
      next.content.cut(
        nextAt[start + region.nextFrom] as number,
        nextAt[start + region.nextTo] as number,
      ),
    );
  }
  return tr;
}
