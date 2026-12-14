import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";

/**
 * The smallest block-level replacement that turns `current` into `next`: the common leading and
 * trailing top-level blocks are kept, and only the blocks in between are replaced. A concurrent
 * editor's unconfirmed steps inside an untouched block then rebase over it, where a whole-document
 * `replaceWith` would drop them (the limit Layer 7.0 recorded). `null` when the two are equal.
 * Pure and DOM-free: the Convex isolate (`transform` of an active OT session) and the browser (the
 * solo -> OT handover replay) both use it.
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
  const offsetOf = (doc: Node, index: number): number => {
    let pos = 0;
    for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
    return pos;
  };
  const from = offsetOf(current, start);
  const to = offsetOf(current, endCurrent);
  const replacement = next.content.cut(offsetOf(next, start), offsetOf(next, endNext));
  const tr = new Transform(current);
  tr.replaceWith(from, to, replacement);
  return tr;
}
