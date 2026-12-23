import { describe, expect, it } from "vitest";
import {
  blocksToMarkdown,
  editorSchema,
  markdownToBlocks,
  markdownToProsemirror,
  UnsupportedMarkdownError,
} from "../index";
import { parseRecordingBlock, serializeRecordingBlock } from "../recording-block";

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
        pauses: [{ offsetMs: 5000, durationMs: 2000 }],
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

describe("recording block pauses", () => {
  const withPauses = {
    recordingId: "r1",
    kind: "meeting",
    lines: [{ speaker: "me", text: "Hi", offsetMs: 1000 }],
    pauses: [
      { offsetMs: 30_000, durationMs: 120_000 },
      { offsetMs: 200_000, durationMs: 5_500 },
    ],
  };

  it("writes the pauses as one header and reads them back exactly", () => {
    const text = serializeRecordingBlock(withPauses);
    expect(text).toContain("pauses: 30000+120000,200000+5500");
    const parsed = parseRecordingBlock(text);
    expect(parsed.ok && parsed.attrs.pauses).toEqual(withPauses.pauses);
  });

  it("writes no header for a recording that never paused", () => {
    expect(serializeRecordingBlock({ ...withPauses, pauses: [] })).not.toContain("pauses");
  });

  it("reads a fence written before pauses existed as one with none", () => {
    const parsed = parseRecordingBlock("id: r1\nkind: voice\n---\n[00:01] ME: Hi");
    expect(parsed.ok && parsed.attrs.pauses).toEqual([]);
  });

  it("refuses a malformed pauses header instead of guessing", () => {
    const parsed = parseRecordingBlock("id: r1\nkind: voice\npauses: 30000\n---");
    expect(parsed).toEqual({ ok: false, line: 2 });
  });

  it("is refused whole by a reader that predates the header", () => {
    // An older reader knows no `pauses` key, and refuses every unknown key; its parse failure names
    // the header line, the same result an unknown key gives today.
    const parsed = parseRecordingBlock("id: r1\nkind: voice\nfuture: 1\n---");
    expect(parsed).toEqual({ ok: false, line: 2 });
    expect(() =>
      markdownToProsemirror("```rumik-recording\nid: r1\nkind: voice\nfuture: 1\n---\n```\n"),
    ).toThrow(UnsupportedMarkdownError);
  });
});
