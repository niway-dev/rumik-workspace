import type { LeaseChipProps } from "../lease-chip";
import type { IssueItemProps } from "../issue-card";
import type { StatusCategory } from "../status-glyph";
import { sortKeyForSlot } from "./rank";

/** Pixels the pointer must travel before a press becomes a drag; below it, it is a click. */
export const DRAG_THRESHOLD = 4;
/** The pointer within this many pixels of the board's horizontal edge scrolls the board. */
export const AUTO_SCROLL_EDGE = 48;
const AUTO_SCROLL_MAX = 18;

export type BoardStatus = { id: string; name: string; category: StatusCategory };

/** What the board needs of one card: the card's look plus the facts the move rules read. */
export type BoardCardItem = Omit<IssueItemProps, "onOpen" | "onAuxClick" | "lease" | "selected"> & {
  id: string;
  statusId: string;
  /** Fractional index inside the column; `""` for a draft create, which has no rank yet. */
  sortKey: string;
  lease?: LeaseChipProps | null;
  /** A move of this card waits in the outbox. */
  queued?: boolean;
};

export type BoardColumnData = { status: BoardStatus; items: BoardCardItem[] };

/** A resolved move, ready to send as one `updateIssue` patch. */
export type BoardMove = {
  item: BoardCardItem;
  fromStatusId: string;
  statusId: string;
  /** Manual order only: the rank between the visible neighbours. Absent in a sorted view. */
  sortKey?: string;
  /** 1-based place in the target column, for the announcement. */
  position: number;
  /** Cards in the target column after the move. */
  total: number;
};

/** The slot a lifted card would drop into. `index` counts the target column without the card. */
export type Lift = {
  id: string;
  fromStatusId: string;
  fromIndex: number;
  statusId: string;
  index: number;
};

/** How a card is named in a sentence: its key, or its title while it has none. */
export const labelOf = (item: Pick<BoardCardItem, "issueKey" | "title">): string =>
  item.issueKey ?? item.title;

const findCard = (columns: BoardColumnData[], id: string) => {
  for (let c = 0; c < columns.length; c++) {
    const i = columns[c]!.items.findIndex((item) => item.id === id);
    if (i >= 0) return { column: c, index: i, item: columns[c]!.items[i]! };
  }
  return null;
};

export function startLift(columns: BoardColumnData[], id: string): Lift | null {
  const found = findCard(columns, id);
  if (found === null) return null;
  const statusId = columns[found.column]!.status.id;
  return { id, fromStatusId: statusId, fromIndex: found.index, statusId, index: found.index };
}

/** Cards of a column in display order, without the card being moved. */
export const withoutCard = (items: BoardCardItem[], id: string) =>
  items.filter((item) => item.id !== id);

/** Where a lifted card moves for an arrow key. Up and down only change the slot in manual order. */
export function moveLift(
  columns: BoardColumnData[],
  lift: Lift,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  manual: boolean,
): Lift {
  const at = columns.findIndex((column) => column.status.id === lift.statusId);
  const sizeOf = (c: number) => withoutCard(columns[c]!.items, lift.id).length;
  if (key === "ArrowUp" || key === "ArrowDown") {
    if (!manual) return lift;
    const index = Math.max(0, Math.min(sizeOf(at), lift.index + (key === "ArrowUp" ? -1 : 1)));
    return { ...lift, index };
  }
  const next = Math.max(0, Math.min(columns.length - 1, at + (key === "ArrowLeft" ? -1 : 1)));
  if (next === at) return lift;
  return { ...lift, statusId: columns[next]!.status.id, index: Math.min(lift.index, sizeOf(next)) };
}

/** The card a plain arrow key focuses: up and down in the column, left and right in the next non-empty one. */
export function nextFocus(
  columns: BoardColumnData[],
  id: string,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
): string | null {
  const found = findCard(columns, id);
  if (found === null) return null;
  if (key === "ArrowUp" || key === "ArrowDown") {
    const items = columns[found.column]!.items;
    return items[found.index + (key === "ArrowUp" ? -1 : 1)]?.id ?? null;
  }
  const step = key === "ArrowLeft" ? -1 : 1;
  for (let c = found.column + step; c >= 0 && c < columns.length; c += step) {
    const items = columns[c]!.items;
    if (items.length > 0) return items[Math.min(found.index, items.length - 1)]!.id;
  }
  return null;
}

/**
 * The move a drop would make, or `null` when it changes nothing: the card back in its own slot in
 * manual order, or back in its own column in a sorted view (the view, not the slot, places it).
 * A rank that cannot be worked out (a malformed neighbour key) also gives `null`.
 */
export function resolveMove(
  columns: BoardColumnData[],
  lift: Lift,
  manual: boolean,
): BoardMove | null {
  const found = findCard(columns, lift.id);
  const target = columns.find((column) => column.status.id === lift.statusId);
  if (found === null || target === undefined) return null;
  const sameColumn = lift.statusId === lift.fromStatusId;
  if (sameColumn && (!manual || lift.index === lift.fromIndex)) return null;
  const others = withoutCard(target.items, lift.id);
  let sortKey: string | undefined;
  if (manual) {
    try {
      sortKey = sortKeyForSlot(
        others.map((item) => item.sortKey),
        lift.index,
      );
    } catch {
      return null;
    }
  }
  return {
    item: found.item,
    fromStatusId: lift.fromStatusId,
    statusId: lift.statusId,
    ...(sortKey === undefined ? {} : { sortKey }),
    position: manual ? lift.index + 1 : sameColumn ? lift.index + 1 : others.length + 1,
    total: others.length + 1,
  };
}

/** `[statusId, patch]` of a move as the one `updateIssue` patch the spec names. */
export function patchOf(move: BoardMove): { statusId?: string; sortKey?: string } {
  const patch: { statusId?: string; sortKey?: string } = {};
  if (move.statusId !== move.fromStatusId) patch.statusId = move.statusId;
  if (move.sortKey !== undefined) patch.sortKey = move.sortKey;
  return patch;
}

/** The slot a pointer at `y` is over: the number of cards whose vertical middle is above it. */
export function dropIndexAt(middles: readonly number[], y: number): number {
  let index = 0;
  for (const middle of middles) if (middle < y) index++;
  return index;
}

export type Box = { left: number; right: number; top: number; bottom: number };

/** The column under the pointer, `null` outside the board or in a gap between columns. */
export function columnAt(
  board: Box,
  columns: readonly (Box & { id: string })[],
  x: number,
  y: number,
): string | null {
  if (y < board.top || y > board.bottom || x < board.left || x > board.right) return null;
  return columns.find((column) => x >= column.left && x <= column.right)?.id ?? null;
}

/** Pixels to scroll the board by this frame: negative near the left edge, positive near the right. */
export function autoScrollDelta(
  x: number,
  board: Pick<Box, "left" | "right">,
  edge = AUTO_SCROLL_EDGE,
): number {
  if (x < board.left || x > board.right) return 0;
  const fromLeft = x - board.left;
  const fromRight = board.right - x;
  if (fromLeft < edge) return -Math.ceil(((edge - fromLeft) / edge) * AUTO_SCROLL_MAX);
  if (fromRight < edge) return Math.ceil(((edge - fromRight) / edge) * AUTO_SCROLL_MAX);
  return 0;
}

export const HELP_TEXT =
  "Press Space to lift. Arrow keys move it, Space or Enter drops it, Escape cancels. Press M to move to a column.";

/** The sentence a screen reader hears when a card is lifted or its slot changes. */
export function slotText(
  columns: BoardColumnData[],
  lift: Lift,
  manual: boolean,
  verb: "Picked up" | "Moved to",
): string {
  const column = columns.find((c) => c.status.id === lift.statusId);
  const item = findCard(columns, lift.id)?.item;
  if (column === undefined || item === undefined) return "";
  const total = withoutCard(column.items, lift.id).length + 1;
  const where = manual
    ? `${column.status.name}, position ${lift.index + 1} of ${total}`
    : column.status.name;
  return verb === "Picked up"
    ? `Picked up ${labelOf(item)}. ${where}. ${HELP_TEXT}`
    : `${manual ? "" : "Moved to "}${where}.`;
}

export const droppedText = (move: BoardMove, status: BoardStatus, manual: boolean) =>
  manual
    ? `${labelOf(move.item)} moved to ${status.name}, position ${move.position} of ${move.total}.`
    : `${labelOf(move.item)} moved to ${status.name}.`;
