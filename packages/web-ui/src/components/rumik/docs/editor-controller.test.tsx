import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getSuggestionController } from "./editor-interactions";
import {
  createEditor,
  destroyEditors,
  mockLayout,
  paragraph,
  press,
  text,
  typeText,
} from "./editor-test-helpers";

beforeAll(mockLayout);
afterEach(() => vi.useRealTimers());

function setup(content = [paragraph()], options = {}, editable = true) {
  const editor = createEditor(content, options, editable);
  const controller = getSuggestionController(editor)!;
  const handler = vi.fn(() => true);
  controller.setKeyHandler(handler);
  return { editor, controller, handler };
}

describe("SuggestionController", () => {
  it("opens and tracks / @ # and [[ as the writer types", () => {
    const { editor, controller } = setup();
    typeText(editor, "/he");
    expect(controller.getSession()).toMatchObject({ query: "he", range: { from: 1, to: 4 } });
    expect(controller.getSession()?.trigger.id).toBe("command");
    typeText(editor, "llo ");
    typeText(editor, "and @Ru");
    expect(controller.getSession()?.trigger.id).toBe("mention");
    typeText(editor, "n #la");
    expect(controller.getSession()?.trigger.id).toBe("tag");
    typeText(editor, " [[Doc");
    expect(controller.getSession()).toMatchObject({ query: "Doc" });
    expect(controller.getSession()?.trigger.id).toBe("wiki");
  });

  it("closes when the caret leaves the trigger or the text no longer fits it", () => {
    const { editor, controller } = setup();
    typeText(editor, "@Ana");
    expect(controller.getSession()).not.toBeNull();
    editor.commands.setTextSelection(1);
    expect(controller.getSession()).toBeNull();
    editor.commands.setTextSelection(5);
    expect(controller.getSession()).not.toBeNull();
    typeText(editor, "  x");
    expect(controller.getSession()).toBeNull();
  });

  it("reports a new revision when the query or position changes, and not otherwise", () => {
    const { editor, controller } = setup();
    typeText(editor, "/h");
    const first = controller.getSession()!.revision;
    editor.commands.setTextSelection(3);
    expect(controller.getSession()!.revision).toBe(first);
    typeText(editor, "e");
    expect(controller.getSession()!.revision).toBeGreaterThan(first);
  });

  it("notifies subscribers once per change", () => {
    const { editor, controller } = setup();
    const listener = vi.fn();
    controller.subscribe(listener);
    typeText(editor, "/");
    expect(listener).toHaveBeenCalledTimes(1);
    editor.commands.setTextSelection(2);
    expect(listener).toHaveBeenCalledTimes(1);
    typeText(editor, "a");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stays closed after Escape, keeps the typed text, and reopens for a new trigger", () => {
    const { editor, controller, handler } = setup();
    typeText(editor, "@Ru");
    expect(press(editor, "Escape")).toBe(true);
    expect(handler).toHaveBeenCalledWith("Escape");
    handler.mockClear();
    controller.dismiss();
    expect(controller.getSession()).toBeNull();
    expect(text(editor)).toBe("@Ru");
    typeText(editor, "n");
    expect(controller.getSession()).toBeNull();
    expect(text(editor)).toBe("@Run");
    // Deleting the trigger and typing it again is a new trigger.
    editor.commands.setTextSelection({ from: 1, to: 5 });
    editor.commands.deleteSelection();
    typeText(editor, "@");
    expect(controller.getSession()).not.toBeNull();
  });

  it("does not take keys when no menu is open or no UI is registered", () => {
    const { editor, controller, handler } = setup();
    typeText(editor, "plain");
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) press(editor, key);
    expect(handler).not.toHaveBeenCalled();
    const bare = createEditor();
    getSuggestionController(bare);
    typeText(bare, "/");
    expect(press(bare, "ArrowDown")).toBe(false);
    expect(controller.handleKey("Enter")).toBe(false);
  });

  it("lets Enter through when the menu handler declines it", () => {
    const { editor, handler } = setup();
    handler.mockReturnValue(false as never);
    typeText(editor, "@Ana");
    press(editor, "Enter");
    expect(text(editor)).toBe("@Ana");
    expect(editor.state.doc.childCount).toBeGreaterThan(1);
  });

  it("stays literal in code, links, emails, URLs, escapes", () => {
    const code = setup([{ type: "codeBlock", content: [] }]);
    typeText(code.editor, "/h @a #b [[c");
    expect(code.controller.getSession()).toBeNull();

    const inline = setup([
      { type: "paragraph", content: [{ type: "text", text: "x ", marks: [{ type: "code" }] }] },
    ]);
    typeText(inline.editor, "@Ana");
    expect(inline.controller.getSession()).toBeNull();

    // Inside a link the typed text inherits the link; at its end it does not.
    const link = setup([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "a  b",
            marks: [{ type: "link", attrs: { href: "https://example.com" } }],
          },
        ],
      },
    ]);
    link.editor.commands.setTextSelection(3);
    typeText(link.editor, "@Ana");
    expect(link.controller.getSession()).toBeNull();

    for (const literal of [
      "me@example.com",
      "https://x.com/#top",
      "\\@Ana",
      "a\\/b",
      "#ff00aa",
      "#123",
    ]) {
      const { editor, controller } = setup();
      typeText(editor, literal);
      expect(controller.getSession(), literal).toBeNull();
      expect(text(editor)).toBe(literal);
    }
  });

  it("ignores a range selection and a read-only editor", () => {
    const { editor, controller } = setup([paragraph("@Ana")]);
    editor.commands.setTextSelection({ from: 1, to: 5 });
    expect(controller.getSession()).toBeNull();

    const readOnly = setup([paragraph("@Ana")], {}, false);
    readOnly.editor.commands.setTextSelection(5);
    expect(readOnly.controller.getSession()).toBeNull();
  });

  it("closes when the editor turns read-only", () => {
    const { editor, controller } = setup();
    typeText(editor, "/h");
    expect(controller.getSession()).not.toBeNull();
    editor.setEditable(false);
    editor.commands.setTextSelection(1);
    editor.commands.setTextSelection(3);
    expect(controller.getSession()).toBeNull();
  });

  it("stays closed during IME composition and reopens when it ends", async () => {
    const { editor, controller } = setup();
    typeText(editor, "@An");
    expect(controller.getSession()).not.toBeNull();
    editor.view.dom.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    expect(controller.getSession()).toBeNull();
    typeText(editor, "a");
    expect(controller.getSession()).toBeNull();
    editor.view.dom.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await Promise.resolve();
    expect(controller.getSession()).toMatchObject({ query: "Ana" });
  });

  it("closes on blur and reopens on focus while the caret is still in a trigger", () => {
    const { editor, controller } = setup();
    typeText(editor, "/he");
    editor.emit("blur", {
      editor,
      event: new FocusEvent("blur"),
      transaction: editor.state.tr,
    } as never);
    expect(controller.getSession()).toBeNull();
    editor.emit("focus", {
      editor,
      event: new FocusEvent("focus"),
      transaction: editor.state.tr,
    } as never);
    expect(controller.getSession()).toMatchObject({ query: "he" });
  });

  it("stays closed on a transaction while blurred, even with the caret in a trigger", () => {
    const { editor, controller } = setup();
    typeText(editor, "/he");
    editor.emit("blur", {
      editor,
      event: new FocusEvent("blur"),
      transaction: editor.state.tr,
    } as never);
    expect(controller.getSession()).toBeNull();
    // A step that is no focus change (a remote edit elsewhere in the document).
    editor.view.dispatch(editor.state.tr.setMeta("remote", true));
    expect(controller.getSession()).toBeNull();
    editor.emit("focus", {
      editor,
      event: new FocusEvent("focus"),
      transaction: editor.state.tr,
    } as never);
    expect(controller.getSession()).toMatchObject({ query: "he" });
  });

  it("reset forgets a dismissal (a document switch)", () => {
    const { editor, controller } = setup();
    typeText(editor, "/he");
    controller.dismiss();
    controller.reset();
    editor.commands.setTextSelection(2);
    editor.commands.setTextSelection(4);
    expect(controller.getSession()).not.toBeNull();
  });

  it("uses a host-supplied trigger set, and can swap it", () => {
    const { editor, controller } = setup([paragraph()], {
      triggers: [{ id: "issue", char: "!", minQuery: 1 }],
    });
    typeText(editor, "/ @ !12");
    expect(controller.getSession()).toMatchObject({ query: "12" });
    expect(controller.getTriggerIds()).toEqual(["issue"]);
    controller.setTriggers([]);
    expect(controller.getSession()).toBeNull();
  });

  it("is absent for an editor without the extension and after destroy", () => {
    expect(getSuggestionController(null)).toBeNull();
    const { editor, controller } = setup();
    editor.destroy();
    expect(getSuggestionController(editor)).toBeNull();
    expect(() => controller.destroy()).not.toThrow();
  });
});

describe("editor test teardown", () => {
  it("destroys every editor createEditor made and removes its mount", () => {
    const editor = createEditor();
    expect(document.querySelectorAll(".ProseMirror")).toHaveLength(1);
    expect(editor.isDestroyed).toBe(false);
    destroyEditors();
    expect(editor.isDestroyed).toBe(true);
    expect(document.querySelectorAll(".ProseMirror")).toHaveLength(0);
    expect(document.body.children).toHaveLength(0);
  });
});
