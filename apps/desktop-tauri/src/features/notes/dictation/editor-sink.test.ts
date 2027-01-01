import { describe, expect, it } from "vitest";
import { editorSink, type DictationEditor } from "./editor-sink";

describe("editorSink", () => {
  it("refuses text while the editor is not mounted", () => {
    const sink = editorSink(() => null);
    expect(sink.appendParagraph("hello")).toBe(false);
    expect(sink.bodyBytes()).toBeGreaterThanOrEqual(0);
  });

  it("appends to the editor behind the handle and measures its content", () => {
    const paragraphs: string[] = [];
    const editor: DictationEditor = {
      openRecordingSession: () => true,
      appendRecordingLine: () => true,
      updateRecordingBlock: () => true,
      appendParagraph: (text) => (paragraphs.push(text), true),
      appendParagraphParts: (parts) => (
        paragraphs.push(parts.map((part) => part.text).join("")),
        true
      ),
      getContent: () => ({
        type: "doc",
        content: paragraphs.map((text) => ({
          type: "paragraph",
          content: [{ type: "text", text }],
        })),
      }),
    };
    const sink = editorSink(() => editor);
    const empty = sink.bodyBytes();
    expect(sink.appendParagraph("dictated words")).toBe(true);
    expect(paragraphs).toEqual(["dictated words"]);
    expect(sink.bodyBytes()).toBeGreaterThan(empty);
  });

  it("refuses a line of runs while the editor is not mounted, and hands it over when it is", () => {
    expect(editorSink(() => null).appendParagraphParts?.([{ text: "00:52", code: true }])).toBe(
      false,
    );
    const seen: unknown[] = [];
    const sink = editorSink(
      () =>
        ({
          appendParagraphParts: (parts: unknown) => (seen.push(parts), true),
        }) as unknown as DictationEditor,
    );
    const runs = [{ text: "00:52", code: true }, { text: " call back" }];
    expect(sink.appendParagraphParts?.(runs)).toBe(true);
    expect(seen).toEqual([runs]);
  });
});
