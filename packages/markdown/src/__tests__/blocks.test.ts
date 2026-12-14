import { describe, expect, it } from "vitest";
import { blocksToMarkdown, markdownToBlocks, UnsupportedMarkdownError } from "../index";

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("blocksToMarkdown and markdownToBlocks", () => {
  it("writes an empty list as an empty string", () => {
    expect(blocksToMarkdown([])).toBe("");
  });

  it("round-trips a heading, a paragraph and a list", () => {
    const markdown = "## Plan\n\nShip the merge.\n\n- one\n- two\n";
    const blocks = markdownToBlocks(markdown);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "bulletList"]);
    expect(blocksToMarkdown(blocks)).toBe(markdown);
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
  });

  it("returns a single block for a single paragraph", () => {
    expect(markdownToBlocks("Hello")).toEqual([p("Hello")]);
    expect(blocksToMarkdown([p("Hello")]).trim()).toBe("Hello");
  });

  it("throws for a construct outside the editor schema", () => {
    expect(() => markdownToBlocks("<div>raw html</div>")).toThrow(UnsupportedMarkdownError);
  });

  it("rejects front matter in a proposal", () => {
    expect(() => markdownToBlocks("---\nid: x\n---\n\nBody")).toThrow(UnsupportedMarkdownError);
  });
});
