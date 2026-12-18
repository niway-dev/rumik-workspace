import { describe, expect, it } from "vitest";
import {
  applyPendingMoves,
  autoScrollDelta,
  columnAt,
  dropIndexAt,
  isMoveSettled,
  isStripColumn,
  moveLift,
  nextFocus,
  patchOf,
  resolveMove,
  slotText,
  startLift,
  stripIds,
  type BoardCardItem,
  type BoardStatus,
  type BoardColumnData,
  type BoardMove,
} from "./board-model";

const card = (id: string, statusId: string, sortKey: string): BoardCardItem => ({
  id,
  statusId,
  sortKey,
  issueKey: id.toUpperCase(),
  title: `Title ${id}`,
  statusCategory: "unstarted",
  statusName: statusId,
  priority: 0,
  labels: [],
  assigneeName: null,
});

const columns = (): BoardColumnData[] => [
  {
    status: { id: "backlog", name: "Backlog", category: "backlog" },
    items: [card("a", "backlog", "a0")],
  },
  {
    status: { id: "todo", name: "Todo", category: "unstarted" },
    items: [card("b", "todo", "a0"), card("c", "todo", "a1"), card("d", "todo", "a2")],
  },
  { status: { id: "done", name: "Done", category: "completed" }, items: [] },
];

describe("lifting and moving", () => {
  it("starts at the card's own slot", () => {
    expect(startLift(columns(), "c")).toEqual({
      id: "c",
      fromStatusId: "todo",
      fromIndex: 1,
      statusId: "todo",
      index: 1,
    });
    expect(startLift(columns(), "zzz")).toBeNull();
  });

  it("moves the slot with up and down in manual order and clamps at both ends", () => {
    let lift = startLift(columns(), "c")!;
    lift = moveLift(columns(), lift, "ArrowUp", true);
    expect(lift.index).toBe(0);
    expect(moveLift(columns(), lift, "ArrowUp", true).index).toBe(0);
    lift = moveLift(columns(), lift, "ArrowDown", true);
    lift = moveLift(columns(), lift, "ArrowDown", true);
    expect(lift.index).toBe(2);
  });

  it("ignores up and down in a sorted view", () => {
    const lift = startLift(columns(), "c")!;
    expect(moveLift(columns(), lift, "ArrowUp", false)).toBe(lift);
  });

  it("moves across columns, clamping the slot to the target's size", () => {
    let lift = startLift(columns(), "d")!;
    lift = moveLift(columns(), lift, "ArrowRight", true);
    expect(lift).toMatchObject({ statusId: "done", index: 0 });
    expect(moveLift(columns(), lift, "ArrowRight", true)).toBe(lift);
    lift = moveLift(columns(), lift, "ArrowLeft", true);
    expect(lift).toMatchObject({ statusId: "todo", index: 0 });
  });
});

describe("resolveMove", () => {
  it("is null when the card goes back to its own slot", () => {
    expect(resolveMove(columns(), startLift(columns(), "c")!, true)).toBeNull();
  });

  it("is null in a sorted view when the card stays in its column", () => {
    const lift = { ...startLift(columns(), "c")!, index: 0 };
    expect(resolveMove(columns(), lift, false)).toBeNull();
  });

  it("ranks a cross-column drop strictly between the two neighbours", () => {
    const lift = { ...startLift(columns(), "a")!, statusId: "todo", index: 1 };
    const move = resolveMove(columns(), lift, true)!;
    expect(move.statusId).toBe("todo");
    expect(move.sortKey! > "a0" && move.sortKey! < "a1").toBe(true);
    expect(move).toMatchObject({ position: 2, total: 4 });
    expect(patchOf(move)).toEqual({ statusId: "todo", sortKey: move.sortKey });
  });

  it("drops into an empty column with no neighbour", () => {
    const lift = { ...startLift(columns(), "a")!, statusId: "done", index: 0 };
    expect(resolveMove(columns(), lift, true)!.sortKey).toBe("a0");
  });

  it("excludes the dragged card from its own column's neighbours", () => {
    // Dragging b (a0) below c (a1): neighbours are c and d, not b itself.
    const lift = { ...startLift(columns(), "b")!, index: 1 };
    const move = resolveMove(columns(), lift, true)!;
    expect(move.sortKey! > "a1" && move.sortKey! < "a2").toBe(true);
    expect(patchOf(move)).toEqual({ sortKey: move.sortKey });
  });

  it("sends the status only in a sorted view", () => {
    const lift = { ...startLift(columns(), "a")!, statusId: "todo", index: 2 };
    const move = resolveMove(columns(), lift, false)!;
    expect(move.sortKey).toBeUndefined();
    expect(patchOf(move)).toEqual({ statusId: "todo" });
  });
});

describe("focus and pointer geometry", () => {
  it("focuses within the column with up and down, and stops at the ends", () => {
    expect(nextFocus(columns(), "c", "ArrowDown")).toBe("d");
    expect(nextFocus(columns(), "b", "ArrowUp")).toBeNull();
  });

  it("jumps to the nearest non-empty column with left and right, keeping the row", () => {
    expect(nextFocus(columns(), "d", "ArrowLeft")).toBe("a");
    expect(nextFocus(columns(), "a", "ArrowRight")).toBe("b");
    expect(nextFocus(columns(), "d", "ArrowRight")).toBeNull();
  });

  it("counts the cards whose middle is above the pointer", () => {
    expect(dropIndexAt([10, 40, 70], 5)).toBe(0);
    expect(dropIndexAt([10, 40, 70], 50)).toBe(2);
    expect(dropIndexAt([10, 40, 70], 500)).toBe(3);
    expect(dropIndexAt([], 50)).toBe(0);
  });

  it("finds the column under the pointer and none outside the board", () => {
    const board = { left: 0, right: 600, top: 0, bottom: 400 };
    const cols = [
      { id: "x", left: 0, right: 200, top: 0, bottom: 100 },
      { id: "y", left: 212, right: 412, top: 0, bottom: 100 },
    ];
    expect(columnAt(board, cols, 100, 300)).toBe("x");
    expect(columnAt(board, cols, 300, 10)).toBe("y");
    expect(columnAt(board, cols, 206, 10)).toBeNull();
    expect(columnAt(board, cols, 700, 10)).toBeNull();
    expect(columnAt(board, cols, 100, 500)).toBeNull();
  });

  it("scrolls only within 48px of an edge, faster at the edge", () => {
    const board = { left: 0, right: 1000 };
    expect(autoScrollDelta(500, board)).toBe(0);
    expect(autoScrollDelta(40, board)).toBeLessThan(0);
    expect(autoScrollDelta(960, board)).toBeGreaterThan(0);
    expect(autoScrollDelta(2, board)).toBeLessThan(autoScrollDelta(40, board));
    expect(autoScrollDelta(-5, board)).toBe(0);
  });
});

describe("announcements", () => {
  it("names the key, column and position when picked up, and the new slot on a move", () => {
    const lift = startLift(columns(), "c")!;
    expect(slotText(columns(), lift, true, "Picked up")).toMatch(
      /^Picked up C\. Todo, position 2 of 3\./,
    );
    expect(slotText(columns(), { ...lift, index: 0 }, true, "Moved to")).toBe(
      "Todo, position 1 of 3.",
    );
    expect(slotText(columns(), { ...lift, statusId: "done", index: 0 }, false, "Moved to")).toBe(
      "Moved to Done.",
    );
  });
});

describe("pending moves", () => {
  const moveOf = (id: string, statusId: string, over: Partial<BoardMove> = {}): BoardMove => {
    const item = columns()
      .flatMap((column) => column.items)
      .find((candidate) => candidate.id === id)!;
    return { item, fromStatusId: item.statusId, statusId, position: 1, total: 1, ...over };
  };
  const ids = (cols: BoardColumnData[], status: string) =>
    cols.find((column) => column.status.id === status)!.items.map((item) => item.id);

  it("returns the same array when nothing is pending", () => {
    const cols = columns();
    expect(applyPendingMoves(cols, new Map(), true)).toBe(cols);
  });

  it("puts the card in its new column by rank in manual order", () => {
    const move = moveOf("a", "todo", { sortKey: "a0V" });
    const result = applyPendingMoves(columns(), new Map([["a", move]]), true);
    expect(ids(result, "backlog")).toEqual([]);
    expect(ids(result, "todo")).toEqual(["b", "a", "c", "d"]);
    const placed = result[1]!.items[1]!;
    expect(placed).toMatchObject({ statusId: "todo", sortKey: "a0V" });
  });

  it("places a card at the top or the bottom of the column by its rank", () => {
    const top = applyPendingMoves(
      columns(),
      new Map([["a", moveOf("a", "todo", { sortKey: "Zz" })]]),
      true,
    );
    expect(ids(top, "todo")).toEqual(["a", "b", "c", "d"]);
    const bottom = applyPendingMoves(
      columns(),
      new Map([["a", moveOf("a", "todo", { sortKey: "a3" })]]),
      true,
    );
    expect(ids(bottom, "todo")).toEqual(["b", "c", "d", "a"]);
  });

  it("keeps draft creates, which have no rank, above the moved card", () => {
    const cols = columns();
    cols[1]!.items.unshift(card("x", "todo", ""));
    const result = applyPendingMoves(
      cols,
      new Map([["a", moveOf("a", "todo", { sortKey: "Zz" })]]),
      true,
    );
    expect(ids(result, "todo")).toEqual(["x", "a", "b", "c", "d"]);
  });

  it("reorders inside the same column", () => {
    const move = moveOf("d", "todo", { sortKey: "a0V" });
    const result = applyPendingMoves(columns(), new Map([["d", move]]), true);
    expect(ids(result, "todo")).toEqual(["b", "d", "c"]);
  });

  it("uses the move's position in a sorted view, clamped to the column", () => {
    const middle = applyPendingMoves(
      columns(),
      new Map([["a", moveOf("a", "todo", { position: 2 })]]),
      false,
    );
    expect(ids(middle, "todo")).toEqual(["b", "a", "c", "d"]);
    const far = applyPendingMoves(
      columns(),
      new Map([["a", moveOf("a", "todo", { position: 99 })]]),
      false,
    );
    expect(ids(far, "todo")).toEqual(["b", "c", "d", "a"]);
    expect(far[1]!.items.at(-1)!.sortKey).toBe("a0");
  });

  it("does not touch columns that are not involved", () => {
    const cols = columns();
    const result = applyPendingMoves(
      cols,
      new Map([["a", moveOf("a", "todo", { sortKey: "a0V" })]]),
      true,
    );
    expect(result[2]).toBe(cols[2]);
  });

  it("skips a move the rows already show, so the card is never doubled", () => {
    const cols = columns();
    cols[1]!.items.splice(1, 0, card("a", "todo", "a0V"));
    cols[0]!.items = [];
    const move = moveOf("a", "todo", { sortKey: "a0V" });
    expect(isMoveSettled(cols, move, true)).toBe(true);
    expect(applyPendingMoves(cols, new Map([["a", move]]), true)).toBe(cols);
  });

  it("is not settled while the card is in the target column with another rank", () => {
    const cols = columns();
    const move = moveOf("b", "todo", { sortKey: "a1V" });
    expect(isMoveSettled(cols, move, true)).toBe(false);
    expect(isMoveSettled(cols, move, false)).toBe(true);
  });

  it("ignores a move whose card or column is gone", () => {
    const cols = columns();
    const gone = { ...moveOf("a", "todo", { sortKey: "a0V" }), item: card("zzz", "backlog", "a0") };
    expect(applyPendingMoves(cols, new Map([["zzz", gone]]), true)).toBe(cols);
    const noColumn = moveOf("a", "nowhere", { sortKey: "a0V" });
    expect(applyPendingMoves(cols, new Map([["a", noColumn]]), true)).toBe(cols);
  });

  it("applies two pending moves in turn", () => {
    const first = moveOf("a", "todo", { sortKey: "a0V" });
    const second = moveOf("b", "done", { sortKey: "a0" });
    const result = applyPendingMoves(
      columns(),
      new Map([
        ["a", first],
        ["b", second],
      ]),
      true,
    );
    expect(ids(result, "todo")).toEqual(["a", "c", "d"]);
    expect(ids(result, "done")).toEqual(["b"]);
  });
});

describe("strips", () => {
  const column = (id: string, category: BoardStatus["category"], count: number) => ({
    status: { id, name: id, category },
    items: Array.from({ length: count }, (_, index) => ({ id: `${id}-${index}` }) as BoardCardItem),
  });

  it("starts an empty or a completed column as a strip, and the member's choice wins", () => {
    expect(isStripColumn(column("todo", "unstarted", 0), undefined)).toBe(true);
    expect(isStripColumn(column("todo", "unstarted", 2), undefined)).toBe(false);
    expect(isStripColumn(column("done", "completed", 24), undefined)).toBe(true);
    expect(isStripColumn(column("done", "completed", 24), true)).toBe(false);
    expect(isStripColumn(column("todo", "unstarted", 2), false)).toBe(true);
  });

  it("collects the strips by status id, from the member's choices", () => {
    const columns = [column("todo", "unstarted", 2), column("done", "completed", 3)];
    expect([...stripIds(columns, new Map())]).toEqual(["done"]);
    expect([...stripIds(columns, new Map([["done", true]]))]).toEqual([]);
  });

  it("passes over a strip with the horizontal arrows", () => {
    const columns = [
      column("backlog", "backlog", 1),
      column("todo", "unstarted", 0),
      column("done", "completed", 1),
    ];
    const lift = startLift(columns, "backlog-0")!;
    const moved = moveLift(columns, lift, "ArrowRight", true, new Set(["todo"]));
    expect(moved.statusId).toBe("done");
    expect(nextFocus(columns, "backlog-0", "ArrowRight", new Set(["todo"]))).toBe("done-0");
  });
});
