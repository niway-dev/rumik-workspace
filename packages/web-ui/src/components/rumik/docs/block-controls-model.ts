/**
 * The pure parts of the block controls: where a drop lands, how fast to scroll near an edge, what
 * is announced. No DOM, no editor, so each rule has a plain test.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/** The vertical extent of one top-level block, in the same coordinate space as the pointer. */
export type BlockRect = { top: number; bottom: number };

export type DropTarget = {
  /** The gap the block is dropped into: before block `slot` (`blocks.length` is the end). */
  slot: number;
  /** The index the dragged block has after the move. */
  to: number;
  /** Where the drop line is drawn, in the rect coordinate space. */
  lineY: number;
};

/**
 * Which gap the pointer is nearest to, and where the block ends up. `null` when dropping there
 * leaves the block where it is (its own gap or the one below it), so no line is drawn and no move
 * is made.
 */
export function dropTargetAt(
  rects: readonly BlockRect[],
  pointerY: number,
  sourceIndex: number,
): DropTarget | null {
  if (rects.length === 0 || sourceIndex < 0 || sourceIndex >= rects.length) return null;
  let slot = rects.length;
  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i]!;
    if (pointerY < (rect.top + rect.bottom) / 2) {
      slot = i;
      break;
    }
  }
  const to = slot > sourceIndex ? slot - 1 : slot;
  if (to === sourceIndex) return null;
  const lineY = slot < rects.length ? rects[slot]!.top : rects[rects.length - 1]!.bottom;
  return { slot, to, lineY };
}

/**
 * Pixels to scroll this tick: negative near the top edge, positive near the bottom, zero away
 * from both. The speed grows as the pointer gets closer to (or past) the edge.
 */
export function autoScrollDelta(
  pointerY: number,
  viewport: { top: number; bottom: number },
  options: { edge?: number; maxStep?: number } = {},
): number {
  const edge = options.edge ?? 56;
  const maxStep = options.maxStep ?? 20;
  const intoTop = viewport.top + edge - pointerY;
  if (intoTop > 0) return -Math.ceil(Math.min(1, intoTop / edge) * maxStep);
  const intoBottom = pointerY - (viewport.bottom - edge);
  if (intoBottom > 0) return Math.ceil(Math.min(1, intoBottom / edge) * maxStep);
  return 0;
}

/** The block under the pointer: the one whose rect holds `y`, else the nearest one. */
export function blockIndexAtY(rects: readonly BlockRect[], y: number): number | null {
  if (rects.length === 0) return null;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i]!;
    const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

/** Words the controls show or announce. A host replaces any of them to localize. */
export type BlockControlsLabels = {
  add: string;
  handle: string;
  menu: string;
  moveUp: string;
  moveDown: string;
  duplicate: string;
  delete: string;
  dropLine: string;
  turnInto: string;
  /** Leaves the list of types. */
  back: string;
  insertRow: string;
  insertColumn: string;
  deleteRow: string;
  deleteColumn: string;
  /** `Turned paragraph into To-do list.` */
  turned(block: string, type: string): string;
  /** Why a type cannot be chosen. `reason` is a `ConversionRefusal`. */
  notConvertible(reason: string): string;
  rowInserted: string;
  columnInserted: string;
  rowDeleted: string;
  columnDeleted: string;
  /** Why a row or column action is off. `reason` is a `TableRefusal`. */
  tableRefused(reason: string): string;
  /** Shown in the block menu when the active block is a heading, before section moves exist. */
  headingMovesAlone: string;
  /** `Moved Heading 2 up to position 2 of 8.` */
  moved(block: string, position: number, total: number): string;
  duplicated(block: string, position: number, total: number): string;
  deleted(block: string): string;
  added(): string;
  dragStarted(block: string): string;
  dragOver(block: string, position: number, total: number): string;
  dragCancelled(block: string): string;
  /** Why a move did not happen. `reason` is the planner's reason. */
  refused(reason: string): string;
  /** Said when the move items are disabled; the same reasons as `refused`. */
  unavailable(reason: string): string;
  undoRefused(kind: "undo" | "redo"): string;
  blockNames: Record<string, string>;
};

const REFUSALS: Record<string, string> = {
  "read-only": "This document is read-only.",
  offline: "Moving blocks needs a connection. Reconnect to move this block.",
  "collaboration-unproven":
    "Moving blocks is off while others can edit this document. You can still duplicate and delete.",
  unproven: "Moving blocks is off because it could not be checked as safe.",
  "source-gone": "The block was removed, so it was not moved.",
  "destination-gone": "The place you chose was removed, so the block was not moved.",
  "destination-invalid": "The place you chose changed, so the block was not moved.",
  "stale-intent": "The document changed, so the block was not moved.",
  "same-position": "The block is already there.",
  "out-of-range": "There is no block there.",
};

const CONVERSION_REFUSALS: Record<string, string> = {
  "code-plain-text": "A code block can only hold plain text.",
  "heading-line-break": "Heading 3 cannot keep a line break.",
  "callout-content": "A callout cannot hold a table, a file, a recording or another callout.",
  "list-needs-text": "A list item has to start with text.",
};

const TABLE_REFUSALS: Record<string, string> = {
  "header-row": "The header row cannot be deleted.",
  "last-row": "A table keeps at least one body row.",
  "last-column": "A table keeps at least one column.",
  "merged-cells": "A table with merged cells cannot be changed here.",
};

export const DEFAULT_BLOCK_CONTROLS_LABELS: BlockControlsLabels = {
  add: "Add a block below",
  handle: "Block actions. Drag to move, or press Enter for the menu",
  menu: "Block actions",
  moveUp: "Move up",
  moveDown: "Move down",
  duplicate: "Duplicate",
  delete: "Delete",
  dropLine: "Drop here",
  turnInto: "Turn into",
  back: "Back",
  insertRow: "Insert row below",
  insertColumn: "Insert column right",
  deleteRow: "Delete row",
  deleteColumn: "Delete column",
  turned: (block, type) => `Turned ${block} into ${type}.`,
  notConvertible: (reason) => CONVERSION_REFUSALS[reason] ?? "This block cannot be that type.",
  rowInserted: "Added a row.",
  columnInserted: "Added a column.",
  rowDeleted: "Deleted a row.",
  columnDeleted: "Deleted a column.",
  tableRefused: (reason) => TABLE_REFUSALS[reason] ?? "The table was not changed.",
  headingMovesAlone: "Moves the heading alone; content below stays put.",
  moved: (block, position, total) => `Moved ${block} to position ${position} of ${total}.`,
  duplicated: (block, position, total) =>
    `Duplicated ${block}. The copy is at position ${position} of ${total}.`,
  deleted: (block) => `Deleted ${block}.`,
  added: () => "Added a block below.",
  dragStarted: (block) =>
    `Dragging ${block}. Move the pointer to a place and release, or press Escape to cancel.`,
  dragOver: (block, position, total) => `Drop ${block} at position ${position} of ${total}.`,
  dragCancelled: (block) => `Move of ${block} cancelled.`,
  refused: (reason) => REFUSALS[reason] ?? "The block was not moved.",
  unavailable: (reason) => REFUSALS[reason] ?? "Moving is unavailable.",
  undoRefused: (kind) =>
    `Others changed the document after the move, so ${kind} would overwrite their text. Move the block back with its menu.`,
  blockNames: {
    paragraph: "paragraph",
    heading: "heading",
    bulletList: "bulleted list",
    orderedList: "numbered list",
    taskList: "to-do list",
    blockquote: "quote",
    codeBlock: "code block",
    table: "table",
    horizontalRule: "divider",
    callout: "callout",
    image: "image",
    fileBlock: "file",
    recordingBlock: "recording",
  },
};

/** `heading 2`, `paragraph`, `table`: what a screen reader hears for a block. */
export function describeBlock(node: ProseMirrorNode, labels: BlockControlsLabels): string {
  const name = labels.blockNames[node.type.name] ?? node.type.name;
  const level = node.type.name === "heading" ? (node.attrs as { level?: number }).level : undefined;
  return level === undefined ? name : `${name} ${level}`;
}
