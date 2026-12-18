import { describe, expect, it } from "vitest";
import {
  autoScrollDelta,
  blockIndexAtY,
  DEFAULT_BLOCK_CONTROLS_LABELS,
  describeBlock,
  dropTargetAt,
  type BlockRect,
} from "./block-controls-model";
import { createBlockEditor, paragraphs } from "./block-controls-test-kit";

const rects: BlockRect[] = [
  { top: 0, bottom: 30 },
  { top: 40, bottom: 70 },
  { top: 80, bottom: 110 },
  { top: 120, bottom: 150 },
];

describe("dropTargetAt", () => {
  it("drops into the gap nearest the pointer and reports the final index", () => {
    // Block 0 dragged down to the gap before block 3 ends up at index 2.
    expect(dropTargetAt(rects, 110, 0)).toEqual({ slot: 3, to: 2, lineY: 120 });
    // Dragged up to the first gap.
    expect(dropTargetAt(rects, 5, 2)).toEqual({ slot: 0, to: 0, lineY: 0 });
  });

  it("draws the end line under the last block", () => {
    expect(dropTargetAt(rects, 400, 0)).toEqual({ slot: 4, to: 3, lineY: 150 });
  });

  it("has no target where the block already is: its own gap and the gap below it", () => {
    expect(dropTargetAt(rects, 20, 1)).toBeNull();
    expect(dropTargetAt(rects, 50, 1)).toBeNull();
    expect(dropTargetAt(rects, 400, 3)).toBeNull();
  });

  it("has no target for an unknown source or an empty document", () => {
    expect(dropTargetAt([], 10, 0)).toBeNull();
    expect(dropTargetAt(rects, 10, 9)).toBeNull();
    expect(dropTargetAt(rects, 10, -1)).toBeNull();
  });
});

describe("autoScrollDelta", () => {
  const viewport = { top: 0, bottom: 600 };
  it("is zero away from the edges", () => {
    expect(autoScrollDelta(300, viewport)).toBe(0);
  });
  it("scrolls up near the top and down near the bottom, faster closer to the edge", () => {
    expect(autoScrollDelta(10, viewport)).toBeLessThan(0);
    expect(autoScrollDelta(590, viewport)).toBeGreaterThan(0);
    expect(Math.abs(autoScrollDelta(2, viewport))).toBeGreaterThan(
      Math.abs(autoScrollDelta(40, viewport)),
    );
  });
  it("is capped when the pointer leaves the viewport", () => {
    expect(autoScrollDelta(-500, viewport)).toBe(-20);
    expect(autoScrollDelta(5000, viewport)).toBe(20);
  });
});

describe("blockIndexAtY", () => {
  it("finds the block holding the pointer, else the nearest one", () => {
    expect(blockIndexAtY(rects, 50)).toBe(1);
    expect(blockIndexAtY(rects, 74)).toBe(1);
    expect(blockIndexAtY(rects, 78)).toBe(2);
    expect(blockIndexAtY(rects, -20)).toBe(0);
    expect(blockIndexAtY(rects, 999)).toBe(3);
    expect(blockIndexAtY([], 10)).toBeNull();
  });
});

describe("describeBlock", () => {
  it("names the block and a heading's level", () => {
    const editor = createBlockEditor([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "T" }] },
      ...paragraphs("p"),
    ]);
    expect(describeBlock(editor.state.doc.child(0), DEFAULT_BLOCK_CONTROLS_LABELS)).toBe(
      "heading 2",
    );
    expect(describeBlock(editor.state.doc.child(1), DEFAULT_BLOCK_CONTROLS_LABELS)).toBe(
      "paragraph",
    );
    editor.destroy();
  });
});
