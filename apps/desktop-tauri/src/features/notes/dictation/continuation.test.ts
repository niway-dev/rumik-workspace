import { describe, expect, it } from "vitest";
import {
  continuationTitle,
  continuedFromParagraph,
  continuedInParagraph,
  partOf,
} from "./continuation";

describe("continuationTitle", () => {
  it("appends the part to a title and falls back to Untitled", () => {
    expect(continuationTitle("Meeting", 2)).toBe("Meeting (part 2)");
    expect(continuationTitle("", 2)).toBe("Untitled (part 2)");
    expect(continuationTitle("   ", 3)).toBe("Untitled (part 3)");
  });

  it("replaces an existing part suffix instead of stacking it", () => {
    expect(continuationTitle("Meeting (part 2)", 3)).toBe("Meeting (part 3)");
    expect(continuationTitle("Meeting (Part 12) ", 13)).toBe("Meeting (part 13)");
    expect(continuationTitle("(part 2)", 3)).toBe("Untitled (part 3)");
  });

  it("keeps a part mentioned in the middle of the title", () => {
    expect(continuationTitle("Plan (part 2) draft", 2)).toBe("Plan (part 2) draft (part 2)");
  });
});

describe("partOf", () => {
  it("reads the suffix, and treats a plain title as part 1", () => {
    expect(partOf("Meeting")).toBe(1);
    expect(partOf("Meeting (part 4)")).toBe(4);
    expect(partOf("")).toBe(1);
  });
});

describe("link paragraphs", () => {
  it("are plain text with no wiki-link markup", () => {
    const from = continuedFromParagraph("Meeting");
    const to = continuedInParagraph("Meeting (part 2)");
    expect(from).toBe("Continued from: Meeting");
    expect(to).toBe("Continued in: Meeting (part 2)");
    expect(continuedFromParagraph("")).toBe("Continued from: Untitled");
    for (const text of [from, to]) expect(text).not.toMatch(/\[\[|\]\]/);
  });
});
