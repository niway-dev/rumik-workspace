import { describe, expect, it } from "vitest";
import { READING_LINE, readingSectionIndex } from "./doc-outline";

const viewportHeight = 400;
const line = viewportHeight * READING_LINE;

describe("readingSectionIndex", () => {
  it("has no section when the document has no listed heading", () => {
    expect(readingSectionIndex({ headings: [], viewportHeight, atBottom: false })).toBeNull();
    expect(readingSectionIndex({ headings: [], viewportHeight, atBottom: true })).toBeNull();
  });

  it("marks the section that starts above the reading line", () => {
    const headings = [
      { index: 0, top: -500 },
      { index: 1, top: line - 10 },
      { index: 2, top: line + 200 },
    ];
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: false })).toBe(1);
  });

  it("keeps the first section active while the reader is above the next heading", () => {
    const headings = [
      { index: 0, top: 20 },
      { index: 1, top: 600 },
    ];
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: false })).toBe(0);
  });

  it("has no section when the first heading is still below the reading line", () => {
    const headings = [{ index: 0, top: line + 50 }];
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: false })).toBeNull();
  });

  it("marks the last listed section at the bottom, even when it starts below the line", () => {
    // The last section is too short to reach the reading line, so the scroll position decides.
    const headings = [
      { index: 0, top: -700 },
      { index: 1, top: -200 },
      { index: 3, top: line + 300 },
    ];
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: false })).toBe(1);
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: true })).toBe(3);
  });

  it("keeps the heading index of the document, not the position in the list", () => {
    // Index 1 is an empty heading: it is not listed, so the list skips it but keeps the count.
    const headings = [
      { index: 0, top: 10 },
      { index: 2, top: 60 },
    ];
    expect(readingSectionIndex({ headings, viewportHeight, atBottom: false })).toBe(2);
  });
});
