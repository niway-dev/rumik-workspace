import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import { ReplaceAroundStep, Transform, type Mapping, type Step } from "@tiptap/pm/transform";

/**
 * Layer 5 move experiment (docs editor spec, AC9-AC10): moving one top-level block.
 *
 * ProseMirror steps keep the relative order of every position they retain, so a reorder has to
 * rewrite at least one of the two swapped blocks. A rewrite loses an edit that is concurrent with
 * it: `prosemirror-collab` maps the other writer's unconfirmed step over the deletion and drops it
 * without a trace. This module therefore makes the MOVED block the retained one, by moving its
 * content through the `gap` of a `ReplaceAroundStep`, and rewrites the blocks it crosses.
 *
 *   - An edit inside the moved block survives in every arrival order.
 *   - An edit inside a crossed block is still lost when it is unconfirmed on another client at the
 *     moment the move is accepted. Nothing on the sender side can see it, and the server only
 *     compares versions. See `blockMoveAvailability`: collaborative moves stay off.
 *
 * Pure: no editor, no collab plugin, no DOM. The server-side wrappers can parse and replay the
 * steps because `ReplaceAroundStep` is a standard step.
 */

export type MoveRefusal = "out-of-range" | "same-position";

export type BlockMovePlan =
  | { ok: true; transform: Transform; steps: Step[]; from: number; to: number }
  | { ok: false; reason: MoveRefusal };

/** The position at which top-level block `index` starts (`doc.childCount` gives the end). */
export function blockStart(doc: Node, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

/**
 * Moves the top-level block at `from` so that it sits at index `to` afterwards (both are indexes
 * into the current children, `0 <= to < childCount`). A one-line paragraph is a block of its own:
 * a line wrapped by width or separated by Shift+Enter is inside one paragraph and never splits.
 */
export function planBlockMove(doc: Node, from: number, to: number): BlockMovePlan {
  const count = doc.childCount;
  if (!Number.isInteger(from) || !Number.isInteger(to))
    return { ok: false, reason: "out-of-range" };
  if (from < 0 || to < 0 || from >= count || to >= count)
    return { ok: false, reason: "out-of-range" };
  if (from === to) return { ok: false, reason: "same-position" };

  const source = doc.child(from);
  const first = Math.min(from, to);
  const last = Math.max(from, to);
  const rangeFrom = blockStart(doc, first);
  const rangeTo = blockStart(doc, last + 1);
  const sourceStart = blockStart(doc, from);
  const sourceEnd = sourceStart + source.nodeSize;

  // The new order of the range: every block but the source, with the source back at `to`.
  const crossed: Node[] = [];
  for (let i = first; i <= last; i += 1) if (i !== from) crossed.push(doc.child(i));
  const shell = source.copy(Fragment.empty);
  const order = [...crossed.slice(0, to - first), shell, ...crossed.slice(to - first)];
  let insert = 0;
  for (const node of order) {
    if (node === shell) break;
    insert += node.nodeSize;
  }

  const tr = new Transform(doc);
  if (source.isLeaf) {
    // A leaf has no content to retain, so there is nothing a concurrent edit could land in.
    tr.replaceWith(
      rangeFrom,
      rangeTo,
      Fragment.from(order.map((node) => (node === shell ? source : node))),
    );
  } else {
    tr.step(
      new ReplaceAroundStep(
        rangeFrom,
        rangeTo,
        sourceStart + 1,
        sourceEnd - 1,
        new Slice(Fragment.from(order), 0, 0),
        insert + 1,
        false,
      ),
    );
  }
  return { ok: true, transform: tr, steps: tr.steps, from, to };
}

/**
 * A point that follows a top-level block through later steps. A block with content is followed by
 * its first interior position, because content is what a rewrite or a concurrent move retains; a
 * leaf has no interior, so its start boundary stands in. Never the text: duplicate paragraphs and
 * an edited block keep their identity.
 */
export type BlockAnchor = { pos: number; leaf: boolean };

/** A move as the person asked for it, anchored by position and not by what the block says. */
export type MoveIntent = {
  source: BlockAnchor;
  /** The block the source goes past: it ends up before it (`up`) or after it (`down`). */
  destination: BlockAnchor;
  direction: "up" | "down";
};

function anchorOf(doc: Node, index: number): BlockAnchor {
  const start = blockStart(doc, index);
  const node = doc.child(index);
  return node.isLeaf ? { pos: start, leaf: true } : { pos: start + 1, leaf: false };
}

export function captureMoveIntent(doc: Node, from: number, to: number): MoveIntent | null {
  if (from < 0 || from >= doc.childCount || to < 0 || to >= doc.childCount || from === to) {
    return null;
  }
  return {
    source: anchorOf(doc, from),
    destination: anchorOf(doc, to),
    direction: to > from ? "down" : "up",
  };
}

/**
 * The intent that undoes a move once it was applied: call it on the document the move produced.
 * Undo is a forward move planned on the current document, so it carries every edit made meanwhile.
 * Reverting the move's own inverted steps would put back the old text of every block it crossed.
 */
export function inverseMoveIntent(movedDoc: Node, from: number, to: number): MoveIntent | null {
  return captureMoveIntent(movedDoc, to, from);
}

export type CancelReason =
  | "source-gone"
  | "destination-gone"
  | "destination-invalid"
  | "stale-intent";

export type IntentResolution =
  | { status: "ready"; from: number; to: number }
  | { status: "cancelled"; reason: CancelReason };

/** The index of the block an anchor follows to, or why it cannot be followed. */
function followAnchor(
  doc: Node,
  anchor: BlockAnchor,
  mapping: Mapping | undefined,
): number | "gone" | "invalid" {
  let pos = anchor.pos;
  if (mapping !== undefined) {
    const after = mapping.mapResult(pos, 1);
    // A leaf is gone when the token after its boundary was deleted. A block with content is gone
    // only when both of its interior neighbours were: deleting the first words of a block is an
    // edit, not the end of the block.
    const gone = anchor.leaf ? after.deleted : after.deleted && mapping.mapResult(pos, -1).deleted;
    if (gone) return "gone";
    pos = after.pos;
  }
  if (pos < 0 || pos > doc.content.size) return "invalid";
  const $pos = doc.resolve(pos);
  if (anchor.leaf) {
    return $pos.depth === 0 && $pos.nodeAfter?.isLeaf === true ? $pos.index() : "gone";
  }
  // An interior position: its top-level ancestor is the block.
  return $pos.depth >= 1 ? $pos.index(0) : "gone";
}

/**
 * Follows the original range through later steps (`mapping` runs from the document the intent was
 * captured on to `doc`; omit it when `doc` is that document). A source that was deleted stays
 * deleted: the move is cancelled and never brings the block back. A destination that was deleted,
 * or that is no longer on the side the move heads for, cancels too: the person asked for a place
 * that is gone, and a silent guess would move the block somewhere they never saw.
 */
export function resolveMoveIntent(
  doc: Node,
  intent: MoveIntent,
  mapping?: Mapping,
): IntentResolution {
  const from = followAnchor(doc, intent.source, mapping);
  if (from === "gone") return { status: "cancelled", reason: "source-gone" };
  if (from === "invalid") return { status: "cancelled", reason: "stale-intent" };
  const to = followAnchor(doc, intent.destination, mapping);
  if (to === "gone") return { status: "cancelled", reason: "destination-gone" };
  if (to === "invalid" || from === to)
    return { status: "cancelled", reason: "destination-invalid" };
  if (intent.direction === "down" ? to < from : to > from) {
    return { status: "cancelled", reason: "destination-invalid" };
  }
  return { status: "ready", from, to };
}

/**
 * Whether the move controls may be offered. The collision experiment (`block-move.test.ts`) proves
 * the planner keeps an edit inside the moved block and every edit another writer has already
 * confirmed, but not an edit that is still unconfirmed in the block the move crosses. Until a
 * rebase hook that detects such a dropped step exists, a session with a second editor refuses.
 */
export const COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE = false;

export type BlockMoveAvailability =
  | { enabled: true }
  | { enabled: false; reason: "collaboration-unproven" | "read-only" };

export function blockMoveAvailability(input: {
  readOnly: boolean;
  /** The editor is attached to a live OT session (two or more editors, or a session is live). */
  otAttached: boolean;
}): BlockMoveAvailability {
  if (input.readOnly) return { enabled: false, reason: "read-only" };
  if (input.otAttached && !COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE) {
    return { enabled: false, reason: "collaboration-unproven" };
  }
  return { enabled: true };
}
