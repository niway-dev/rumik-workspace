import { describe, expect, it } from "vitest";
import {
  blocksToMarkdown,
  editorSchema,
  markdownToBlocks,
  markdownToProsemirror,
  UnsupportedMarkdownError,
} from "../index";

const fence = (...content: string[]) => ["```rumik-recording", ...content, "```", ""].join("\n");

describe("recording block", () => {
  it("reads a fence with blank and escaped lines", () => {
    const [block] = markdownToBlocks(
      fence("id: r1", "kind: voice", "---", "", "[75:03] ME: one\\ntwo"),
    ) as { type: string; attrs: { lines: unknown[]; segments: number } }[];

    expect(block!.type).toBe("recordingBlock");
    expect(block!.attrs.segments).toBe(1);
    expect(block!.attrs.lines).toEqual([{ speaker: "me", text: "one\ntwo", offsetMs: 4_503_000 }]);
  });

  it("survives the offline merge bridge", () => {
    const blocks = markdownToBlocks(
      fence("id: r1", "kind: meeting", "title: Call", "---", "[00:01] THEM: hi"),
    );

    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
  });

  it("writes line and paragraph separators escaped and reads them back", () => {
    const value = "one\u2028two\u2029three \\u2028";
    const block = {
      type: "recordingBlock",
      attrs: {
        recordingId: "r1",
        kind: "meeting",
        title: value,
        startedAt: null,
        durationMs: 1000,
        segments: 1,
        resumedAt: [],
        lines: [{ speaker: value, text: value, offsetMs: 1000 }],
      },
    };

    const markdown = blocksToMarkdown([block]);

    expect(markdown).not.toMatch(/[\u2028\u2029]/);
    expect(markdownToBlocks(markdown)).toEqual([block]);
  });

  it.each([
    ["a line without a timestamp", fence("id: r1", "kind: voice", "---", "hello"), 5],
    ["a kind outside the two", fence("id: r1", "kind: video", "---"), 3],
    ["an unknown header", fence("id: r1", "kind: voice", "color: red", "---"), 4],
    ["no separator", fence("id: r1", "kind: voice"), 3],
    ["no id", fence("kind: voice", "---"), 3],
    ["a recording inside a callout", "> [!NOTE]\n> ```rumik-recording\n> id: r1\n> ```\n", 2],
  ])("refuses %s instead of dropping text", (_name, markdown, line) => {
    expect(() => markdownToProsemirror(markdown)).toThrow(UnsupportedMarkdownError);
    expect(() => markdownToProsemirror(markdown)).toThrow(`"recordingBlock" at line ${line}`);
  });

  it("is a draggable atom", () => {
    const type = editorSchema.nodes.recordingBlock!;

    expect(type.isAtom).toBe(true);
    expect(type.spec.draggable).toBe(true);
  });
});
