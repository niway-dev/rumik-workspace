import { describe, expect, it } from "vitest";
import {
  autoScrollDelta,
  columnAt,
  dropIndexAt,
  moveLift,
  nextFocus,
  patchOf,
  resolveMove,
  slotText,
  startLift,
  type BoardCardItem,
  type BoardColumnData,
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
