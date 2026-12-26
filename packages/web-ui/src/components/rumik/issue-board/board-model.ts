import type { LeaseChipProps } from "../lease-chip";
import type { IssueItemProps } from "../issue-card";
import type { StatusCategory } from "../status-glyph";
import { sortKeyForSlot } from "./rank";
import { ISSUES_COPY } from "../../../lib/copy/issues";
import type { Localized } from "../../../lib/copy/messages";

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

/**
 * Whether a column is drawn as a strip (no cards, a click expands it). An empty column and a
 * completed one start as strips; `opened` is the member's choice for this screen session, which
 * wins over that default in either direction (`undefined`: no choice yet).
 */
export function isStripColumn(column: BoardColumnData, opened: boolean | undefined): boolean {
  if (opened !== undefined) return !opened;
  return column.items.length === 0 || column.status.category === "completed";
}

/** The status ids drawn as strips: their cards are not rendered, so keyboard focus and moves skip them. */
export function stripIds(
  columns: readonly BoardColumnData[],
  opened: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  return new Set(
    columns
      .filter((column) => isStripColumn(column, opened.get(column.status.id)))
      .map((column) => column.status.id),
  );
}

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
  strips: ReadonlySet<string> = new Set(),
): Lift {
  const at = columns.findIndex((column) => column.status.id === lift.statusId);
  const sizeOf = (c: number) => withoutCard(columns[c]!.items, lift.id).length;
  if (key === "ArrowUp" || key === "ArrowDown") {
    if (!manual) return lift;
    const index = Math.max(0, Math.min(sizeOf(at), lift.index + (key === "ArrowUp" ? -1 : 1)));
    return { ...lift, index };
  }
  // A strip has no slots to show, so the arrow passes over it to the next column drawn in full.
  const step = key === "ArrowLeft" ? -1 : 1;
  let next = at;
  for (let c = at + step; c >= 0 && c < columns.length; c += step) {
    if (!strips.has(columns[c]!.status.id)) {
      next = c;
      break;
    }
  }
  if (next === at) return lift;
  return { ...lift, statusId: columns[next]!.status.id, index: Math.min(lift.index, sizeOf(next)) };
}

/** The card a plain arrow key focuses: up and down in the column, left and right in the next non-empty one. */
export function nextFocus(
  columns: BoardColumnData[],
  id: string,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  strips: ReadonlySet<string> = new Set(),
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
    if (items.length > 0 && !strips.has(columns[c]!.status.id))
      return items[Math.min(found.index, items.length - 1)]!.id;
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

/**
 * Whether `columns` (the host's rows) already show the move: the card sits in the target column
 * and, in manual order, with the rank the move gave it.
 */
export function isMoveSettled(
  columns: readonly BoardColumnData[],
  move: BoardMove,
  manual: boolean,
): boolean {
  for (const column of columns) {
    const item = column.items.find((candidate) => candidate.id === move.item.id);
    if (item === undefined) continue;
    if (column.status.id !== move.statusId) return false;
    return !manual || move.sortKey === undefined || item.sortKey === move.sortKey;
  }
  return false;
}

/**
 * The columns with every not-yet-settled pending move applied: each card leaves the column it is
 * in and lands in `move.statusId`, so the board shows a finished drop before the store catches up.
 *
 * In manual order the card goes before the first ranked card whose key is greater than the move's
 * (draft creates have no rank and stay on top). A sorted view places cards by a field the board
 * cannot read, so the card goes to the move's 1-based `position` instead, clamped to the column.
 * A move whose card or target column is gone from `columns` is ignored. The same `columns` array
 * comes back when nothing applies, so a memo on it stays stable.
 */
export function applyPendingMoves(
  columns: BoardColumnData[],
  pending: ReadonlyMap<string, BoardMove>,
  manual: boolean,
): BoardColumnData[] {
  let result = columns;
  for (const move of pending.values()) {
    if (isMoveSettled(result, move, manual)) continue;
    const source = result.findIndex((column) =>
      column.items.some((item) => item.id === move.item.id),
    );
    const target = result.findIndex((column) => column.status.id === move.statusId);
    if (source < 0 || target < 0) continue;
    const current = result[source]!.items.find((item) => item.id === move.item.id)!;
    const moved: BoardCardItem = {
      ...current,
      statusId: move.statusId,
      sortKey: move.sortKey ?? current.sortKey,
    };
    const others = withoutCard(result[target]!.items, move.item.id);
    let index: number;
    if (manual && move.sortKey !== undefined) {
      const after = others.findIndex((item) => item.sortKey !== "" && item.sortKey > move.sortKey!);
      index = after < 0 ? others.length : after;
    } else {
      index = Math.max(0, Math.min(move.position - 1, others.length));
    }
    result = result.map((column, c) => {
      if (c === target)
        return { ...column, items: [...others.slice(0, index), moved, ...others.slice(index)] };
      if (c === source) return { ...column, items: withoutCard(column.items, move.item.id) };
      return column;
    });
  }
  return result;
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

/**
 * Pixels to scroll by this frame on one axis, for a pointer at `at` over a scroller that goes from
 * `start` to `end`: negative near the start edge, positive near the end one.
 */
export function autoScrollDelta(
  at: number,
  start: number,
  end: number,
  edge = AUTO_SCROLL_EDGE,
): number {
  if (at < start || at > end) return 0;
  const fromStart = at - start;
  const fromEnd = end - at;
  if (fromStart < edge) return -Math.ceil(((edge - fromStart) / edge) * AUTO_SCROLL_MAX);
  if (fromEnd < edge) return Math.ceil(((edge - fromEnd) / edge) * AUTO_SCROLL_MAX);
  return 0;
}

export const HELP_TEXT: string = ISSUES_COPY.board.help;

/** The sentence a screen reader hears when a card is lifted or its slot changes. */
export function slotText(
  columns: BoardColumnData[],
  lift: Lift,
  manual: boolean,
  verb: "Picked up" | "Moved to",
  copy: Localized<typeof ISSUES_COPY.board> = ISSUES_COPY.board,
): string {
  const column = columns.find((c) => c.status.id === lift.statusId);
  const item = findCard(columns, lift.id)?.item;
  if (column === undefined || item === undefined) return "";
  const total = withoutCard(column.items, lift.id).length + 1;
  const where = manual
    ? copy.position({ column: column.status.name, position: lift.index + 1, total })
    : column.status.name;
  return verb === "Picked up"
    ? copy.pickedUp({ item: labelOf(item), where, help: copy.help })
    : manual
      ? `${where}.`
      : copy.movedTo({ where });
}

export const droppedText = (
  move: BoardMove,
  status: BoardStatus,
  manual: boolean,
  copy: Localized<typeof ISSUES_COPY.board> = ISSUES_COPY.board,
) => {
  const moved = { item: labelOf(move.item), status: status.name };
  return manual
    ? copy.droppedAt({ ...moved, position: move.position, total: move.total })
    : copy.dropped(moved);
};
