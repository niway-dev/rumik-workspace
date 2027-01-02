import { describe, expect, it } from "vitest";
import { drawnRuns, rowWindow } from "./issue-list-window";

const at = (top: number) =>
  rowWindow({ count: 1000, top, view: { top: 0, bottom: 760 }, height: 38 });

describe("rowWindow", () => {
  it("covers the visible rows and a margin on each side", () => {
    expect(at(0)).toEqual({ from: 0, to: 40, height: 38 });
    expect(at(-38 * 500)).toEqual({ from: 480, to: 540, height: 38 });
  });

  it("stays the same for a scroll inside one step", () => {
    expect(at(-38 * 503)).toEqual(at(-38 * 509));
  });

  it("is empty for a group far above or below the screen", () => {
    expect(at(-38 * 5000)).toEqual({ from: 1000, to: 1000, height: 38 });
    expect(at(38 * 500)).toEqual({ from: 0, to: 0, height: 38 });
  });

  it("draws every row when nothing says what is on screen", () => {
    expect(rowWindow({ count: 7, top: 0, view: null, height: 38 })).toEqual({
      from: 0,
      to: 7,
      height: 38,
    });
  });
});

describe("drawnRuns", () => {
  it("adds a kept row with its neighbours, in order", () => {
    expect(drawnRuns(1000, { from: 400, to: 460 }, [900, 2])).toEqual([
      { from: 1, to: 4 },
      { from: 400, to: 460 },
      { from: 899, to: 902 },
    ]);
  });

  it("joins runs that touch and stays inside the group", () => {
    expect(drawnRuns(100, { from: 10, to: 20 }, [20, 0, 99])).toEqual([
      { from: 0, to: 2 },
      { from: 10, to: 22 },
      { from: 98, to: 100 },
    ]);
  });

  it("is empty for an empty window with no kept row", () => {
    expect(drawnRuns(100, { from: 100, to: 100 }, [])).toEqual([]);
  });
});
