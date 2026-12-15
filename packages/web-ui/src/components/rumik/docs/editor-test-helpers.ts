/** Test helpers: a real Tiptap editor on the shared schema, and typing that goes through ProseMirror. */
import { editorExtensions } from "@rumik/markdown";
import { Editor, type JSONContent } from "@tiptap/react";
import { afterEach } from "vitest";
import { DocsInteractions, type DocsInteractionsOptions } from "./editor-interactions";

/** jsdom has no layout; ProseMirror asks for rectangles when it places the caret. */
export function mockLayout(): void {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

export const paragraph = (text?: string): JSONContent =>
  text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" };

/** Editors made by `createEditor` that the current test has not torn down yet, with their mounts. */
const mounted = new Set<{ editor: Editor; element: HTMLElement }>();

/**
 * Destroys every editor `createEditor` made and removes its container. Destroying stops
 * ProseMirror's observers and timers, and the focus that `createEditor` schedules checks
 * `isDestroyed`, so nothing fires after the test (or the jsdom window) is gone.
 */
export function destroyEditors(): void {
  for (const { editor, element } of mounted) {
    if (!editor.isDestroyed) editor.destroy();
    element.remove();
  }
  mounted.clear();
}

// Every test file that imports this helper gets the teardown, so no file can forget it.
afterEach(destroyEditors);

export function createEditor(
  content: JSONContent[] = [paragraph()],
  options: DocsInteractionsOptions = {},
  editable = true,
): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    editable,
    extensions: [...editorExtensions, DocsInteractions.configure(options)],
    content: { type: "doc", content },
  });
  mounted.add({ editor, element });
  editor.commands.focus("end");
  return editor;
}

/** Types one character the way the browser does: through `handleTextInput`, then as plain text. */
export function typeChar(editor: Editor, char: string): void {
  const { view } = editor;
  const { from, to } = view.state.selection;
  const insert = () => view.state.tr.insertText(char, from, to);
  const handled = view.someProp("handleTextInput", (handler) =>
    handler(view, from, to, char, insert),
  );
  if (!handled) view.dispatch(insert());
}

export function typeText(editor: Editor, text: string): void {
  for (const char of text) typeChar(editor, char);
}

type Modifiers = { shift?: boolean; mod?: boolean };

/** Sends a keydown through the editor's key handlers. True when one of them used it. */
export function press(editor: Editor, key: string, modifiers: Modifiers = {}): boolean {
  const { view } = editor;
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey: modifiers.shift,
    ctrlKey: modifiers.mod,
    bubbles: true,
    cancelable: true,
  });
  return view.someProp("handleKeyDown", (handler) => handler(view, event)) === true;
}

/** The document, as the schema would store it (attribute defaults filled in). */
export function normalized(editor: Editor): JSONContent {
  return editor.schema.nodeFromJSON(editor.getJSON()).toJSON() as JSONContent;
}

export const blocks = (editor: Editor): JSONContent[] => editor.getJSON().content ?? [];

/** The text of the document, with no block separators. */
export const text = (editor: Editor): string => editor.state.doc.textContent;

/**
 * Top-level node types. The shared schema keeps one empty paragraph after a final list, code block
 * or rule (a trailing node), so an empty last paragraph after another block is not reported.
 */
export function types(editor: Editor): string[] {
  const nodes = blocks(editor);
  const last = nodes[nodes.length - 1];
  const trailing = nodes.length > 1 && last?.type === "paragraph" && !last.content?.length;
  return (trailing ? nodes.slice(0, -1) : nodes).map((node) => node.type ?? "");
}
