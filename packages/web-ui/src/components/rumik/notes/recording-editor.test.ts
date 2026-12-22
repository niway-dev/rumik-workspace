// The live guard and the line replacement, driven on a bare editor: no React and no node views.
import { Editor } from "@tiptap/core";
import {
  createEditorExtensions,
  RECORDING_BLOCK_NAME,
  type RecordingBlockAttrs,
} from "@rumik/markdown";
import { NodeSelection } from "@tiptap/pm/state";
import type { JSONContent } from "@tiptap/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ALLOW_LIVE_RECORDING_REPLACE, LiveRecordingGuard } from "./recording-editor";

let activeId: string | null = null;
let editor: Editor | null = null;

// jsdom has no clipboard event; the view only needs one to hand to the paste hooks.
beforeAll(() => {
  if (typeof globalThis.ClipboardEvent === "undefined") {
    (globalThis as { ClipboardEvent?: unknown }).ClipboardEvent = class extends Event {};
  }
});

const block = (recordingId: string): JSONContent => ({
  type: RECORDING_BLOCK_NAME,
  attrs: { recordingId, lines: [{ speaker: "me", text: "Hello", offsetMs: 1000 }] },
});
const paragraph = (text = ""): JSONContent =>
  text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] };

function make(content: JSONContent[] = [block("rec-1"), paragraph()]) {
  editor = new Editor({
    extensions: [
      ...createEditorExtensions(),
      LiveRecordingGuard.configure({ activeId: () => activeId }),
    ],
    content: { type: "doc", content },
  });
  return editor;
}

const docOf = (target: Editor) => target.getJSON() as { content: JSONContent[] };
const typesOf = (target: Editor) => docOf(target).content.map((node) => node.type);
const linesOf = (target: Editor) =>
  (docOf(target).content[0]?.attrs as RecordingBlockAttrs | undefined)?.lines ?? [];

function selectBlock(target: Editor) {
  let pos = -1;
  target.state.doc.descendants((node, at) => {
    if (node.type.name === RECORDING_BLOCK_NAME && pos < 0) pos = at;
    return false;
  });
  target.view.dispatch(target.state.tr.setSelection(NodeSelection.create(target.state.doc, pos)));
}

const keyDown = (target: Editor, key: string) =>
  target.view.someProp("handleKeyDown", (handler) =>
    handler(target.view, new KeyboardEvent("keydown", { key })),
  ) === true;

/** What a real key press does: every plugin's handler in turn, the first one that takes it. */
const press = (target: Editor, key: string) => {
  target.view.someProp("handleKeyDown", (handler) =>
    handler(target.view, new KeyboardEvent("keydown", { key })),
  );
};

afterEach(() => {
  editor?.destroy();
  editor = null;
  activeId = null;
});

describe("LiveRecordingGuard", () => {
  it("refuses Backspace and Delete on the block a session records into", () => {
    activeId = "rec-1";
    const target = make();
    selectBlock(target);
    expect(keyDown(target, "Backspace")).toBe(true);
    expect(keyDown(target, "Delete")).toBe(true);
    expect(typesOf(target)).toEqual([RECORDING_BLOCK_NAME, "paragraph"]);
  });

  it("leaves the keys alone when nothing is being recorded", () => {
    const target = make();
    selectBlock(target);
    press(target, "Backspace");
    expect(typesOf(target)).toEqual(["paragraph"]);
  });

  it("refuses a transaction that would drop the live block", () => {
    activeId = "rec-1";
    const target = make();
    const node = target.state.doc.child(0);
    target.view.dispatch(target.state.tr.delete(0, node.nodeSize));
    expect(typesOf(target)).toEqual([RECORDING_BLOCK_NAME, "paragraph"]);
  });

  it("lets a host replace the whole document when it says so", () => {
    activeId = "rec-1";
    const target = make();
    const node = target.state.doc.child(0);
    target.view.dispatch(
      target.state.tr.delete(0, node.nodeSize).setMeta(ALLOW_LIVE_RECORDING_REPLACE, true),
    );
    expect(typesOf(target)).toEqual(["paragraph"]);
  });

  it("still lets a session write its own lines into the live block", () => {
    activeId = "rec-1";
    const target = make();
    target.view.dispatch(target.state.tr.setNodeAttribute(0, "durationMs", 4000));
    expect(docOf(target).content[0]?.type).toBe(RECORDING_BLOCK_NAME);
  });

  it("puts typed text in the paragraph below the live block", () => {
    activeId = "rec-1";
    const target = make();
    selectBlock(target);
    const handled = target.view.someProp("handleTextInput", (handler) =>
      handler(target.view, 0, 1, "typed", () => target.state.tr),
    );
    expect(handled).toBe(true);
    expect(typesOf(target)).toEqual([RECORDING_BLOCK_NAME, "paragraph"]);
    expect(target.getText()).toContain("typed");
  });

  it("makes the paragraph below the live block when it is the last one", () => {
    activeId = "rec-1";
    const target = make([block("rec-1")]);
    selectBlock(target);
    target.view.someProp("handleTextInput", (handler) =>
      handler(target.view, 0, 1, "typed", () => target.state.tr),
    );
    expect(typesOf(target)).toEqual([RECORDING_BLOCK_NAME, "paragraph"]);
  });

  it("puts a paste below the live block instead of over it", () => {
    activeId = "rec-1";
    const target = make();
    selectBlock(target);
    target.view.pasteText("pasted words");
    expect(typesOf(target)).toEqual([RECORDING_BLOCK_NAME, "paragraph"]);
    expect(target.getText()).toContain("pasted words");
    expect(linesOf(target)).toHaveLength(1);
  });

  it("protects only the block of the running session", () => {
    activeId = "rec-2";
    const target = make([block("rec-1"), paragraph("Kept")]);
    selectBlock(target);
    press(target, "Backspace");
    expect(typesOf(target)).toEqual(["paragraph"]);
  });
});
