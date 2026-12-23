import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";

/**
 * Past this many cells in the alignment table (the changed span of each side, multiplied) the diff
 * does not align blocks: the whole changed span is one replacement. Same bound as the three-way
 * merge of `@rumik/domain`; it covers a changed span of about 2,000 blocks a side.
 */
export const MAX_DIFF_ALIGNMENT_CELLS = 4_000_000;

/** Blocks `[from, to)` of the current span become blocks `[nextFrom, nextTo)` of the target span. */
type Region = { from: number; to: number; nextFrom: number; nextTo: number };

/** The regions that differ between two block lists, in document order (an LCS alignment). */
function changedRegions(current: Node[], next: Node[]): Region[] {
  const n = current.length;
  const m = next.length;
  const whole = [{ from: 0, to: n, nextFrom: 0, nextTo: m }];
  if ((n + 1) * (m + 1) > MAX_DIFF_ALIGNMENT_CELLS) return whole;
  // Equal blocks get one number, so a cell of the table compares two integers, not two subtrees.
  const ids = new Map<string, number>();
  const idOf = (block: Node): number => {
    const key = JSON.stringify(block.toJSON());
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const a = current.map(idOf);
  const b = next.map(idOf);
  // lcs[i][j]: the longest common subsequence of a[i..] and b[j..].
  const width = m + 1;
  const lcs = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * width + j + 1] as number) + 1
          : Math.max(lcs[(i + 1) * width + j] as number, lcs[i * width + j + 1] as number);
    }
  }
  const regions: Region[] = [];
  let from = 0;
  let nextFrom = 0;
  let i = 0;
  let j = 0;
  const close = () => {
    if (i > from || j > nextFrom) regions.push({ from, to: i, nextFrom, nextTo: j });
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      close();
      i += 1;
      j += 1;
      from = i;
      nextFrom = j;
    } else if ((lcs[(i + 1) * width + j] as number) >= (lcs[i * width + j + 1] as number)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  i = n;
  j = m;
  close();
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
 * aligned (LCS) and only the regions between them are replaced, one step per region. A concurrent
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
