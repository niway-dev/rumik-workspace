import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Editor, JSONContent } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BlockControls, type BlockControlsProps } from "./block-controls";
import { BLOCK_MOVE_UNDO_REFUSED_EVENT } from "./block-move-port";
import {
  BLOCK_PITCH,
  blockTexts,
  createBlockEditor,
  createTestPlanner,
  layoutBlocks,
  middleOf,
  paragraphs,
  type TestPlanner,
} from "./block-controls-test-kit";
import { mockLayout } from "./editor-test-helpers";
import { expectOverlayContract } from "../../../testing";

beforeAll(mockLayout);

let restore: (() => void) | null = null;
const editors: Editor[] = [];
afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
  for (const editor of editors.splice(0)) editor.destroy();
  vi.useRealTimers();
});

type Options = {
  texts?: string[];
  /** Instead of `texts`. */
  content?: JSONContent[];
  editable?: boolean;
  planner?: TestPlanner | null;
  props?: Partial<BlockControlsProps>;
};

function setup(options: Options = {}) {
  const content = options.content ?? paragraphs(...(options.texts ?? ["A", "B", "C", "D"]));
  const editor = createBlockEditor(content, {
    editable: options.editable ?? true,
    guard: true,
  });
  editors.push(editor);
  restore = layoutBlocks(editor);
  const planner = options.planner === undefined ? createTestPlanner() : options.planner;
  const view = render(
    <BlockControls editor={editor} planner={planner} {...options.props}>
      <div data-testid="host" ref={(element) => element?.append(editor.view.dom)} />
    </BlockControls>,
  );
  const frame = view.container.querySelector("[data-block-controls-frame]") as HTMLElement;
  const hover = (index: number) => fireEvent.mouseMove(frame, { clientY: middleOf(index) });
  const handle = () => screen.getByRole("button", { name: /block actions/i });
  const status = () => screen.getByRole("status").textContent;
  const item = (name: string) => screen.getByRole("menuitem", { name });
  const openMenu = (index: number) => {
    hover(index);
    fireEvent.click(handle());
  };
  return { editor, planner, frame, hover, handle, status, item, openMenu };
}

const isDisabled = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

describe("revealing the controls", () => {
  it("shows + and the handle for the block under the pointer, and moves with it", () => {
    const { hover, frame } = setup();
    expect(frame.querySelector("[data-block-row]")).toBeNull();
    hover(1);
    expect(frame.querySelector("[data-block-row]")?.getAttribute("data-block-row")).toBe("1");
    expect(screen.getByRole("button", { name: "Add a block below" })).toBeTruthy();
    hover(3);
    expect(frame.querySelector("[data-block-row]")?.getAttribute("data-block-row")).toBe("3");
  });

  it("follows the caret when the editor has focus, so the keyboard reveals it too", () => {
    const { editor, frame } = setup();
    fireEvent.focusIn(editor.view.dom);
    act(() => {
      editor.commands.setTextSelection(6);
    });
    expect(frame.querySelector("[data-block-row]")?.getAttribute("data-block-row")).toBe("2");
  });

  it("shows nothing in a read-only editor", () => {
    const { hover, frame } = setup({ editable: false });
    hover(1);
    expect(frame.querySelector("[data-block-controls]")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hangs the controls before the text: the frame pads and pulls back by the gutter", () => {
    const { frame } = setup({ props: { gutter: 48 } });
    expect(frame.style.paddingInlineStart).toBe("48px");
    // The text keeps the column's edge: the negative margin cancels the padding exactly.
    expect(frame.style.marginInlineStart).toBe("-48px");
  });
});

describe("the + button", () => {
  it("inserts a block below, types the trigger so commands open, and undoes in one step", () => {
    const { editor, hover, status } = setup();
    hover(0);
    fireEvent.click(screen.getByRole("button", { name: "Add a block below" }));
    expect(blockTexts(editor)).toEqual(["A", "/", "B", "C", "D"]);
    expect(status()).toBe("Added a block below.");
    act(() => {
      editor.commands.undo();
    });
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
  });

  it("types nothing when the host has no command menu", () => {
    const { editor, hover } = setup({ props: { commandTrigger: null } });
    hover(0);
    fireEvent.click(screen.getByRole("button", { name: "Add a block below" }));
    expect(blockTexts(editor)).toEqual(["A", "", "B", "C", "D"]);
  });
});

describe("the block menu", () => {
  it("keeps the keyboard contract", async () => {
    const { hover, handle } = setup();
    hover(1);
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/docs/block-controls.tsx",
      trigger: handle,
      overlay: () => screen.queryByRole("menu"),
    });
  });

  it("opens from the handle with its actions, and the ends have nowhere to go", () => {
    const { openMenu, item } = setup();
    openMenu(0);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(isDisabled(item("Move up"))).toBe(true);
    expect(isDisabled(item("Move down"))).toBe(false);
    expect(item("Turn into")).toBeTruthy();
    expect(item("Duplicate")).toBeTruthy();
    expect(item("Delete")).toBeTruthy();
    // Table actions are only for the table that holds the caret.
    expect(screen.queryByRole("menuitem", { name: "Delete row" })).toBeNull();
  });

  it("moves the block, announces where it went and stays open for the next move", () => {
    const { editor, openMenu, item, status } = setup();
    openMenu(1);
    fireEvent.click(item("Move down"));
    expect(blockTexts(editor)).toEqual(["A", "C", "B", "D"]);
    expect(status()).toBe("Moved paragraph to position 3 of 4.");
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(item("Move down"));
    expect(blockTexts(editor)).toEqual(["A", "C", "D", "B"]);
    expect(isDisabled(item("Move down"))).toBe(true);
    fireEvent.click(item("Move up"));
    expect(blockTexts(editor)).toEqual(["A", "C", "B", "D"]);
  });

  it("closes an open menu when another writer changes the document, so Delete cannot hit a neighbour", () => {
    const { editor, openMenu } = setup();
    openMenu(2);
    expect(screen.getByRole("menu")).toBeTruthy();
    act(() => {
      editor.commands.insertContentAt(0, {
        type: "paragraph",
        content: [{ type: "text", text: "New" }],
      });
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(blockTexts(editor)).toEqual(["New", "A", "B", "C", "D"]);
  });

  it("undoes a menu move in one step", () => {
    const { editor, openMenu, item } = setup();
    openMenu(0);
    fireEvent.click(item("Move down"));
    act(() => {
      editor.commands.undo();
    });
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
  });

  it("duplicates and deletes, closing the menu and announcing both", () => {
    const { editor, openMenu, item, status } = setup();
    openMenu(1);
    fireEvent.click(item("Duplicate"));
    expect(blockTexts(editor)).toEqual(["A", "B", "B", "C", "D"]);
    expect(status()).toBe("Duplicated paragraph. The copy is at position 3 of 5.");
    expect(screen.queryByRole("menu")).toBeNull();
    openMenu(0);
    fireEvent.click(item("Delete"));
    expect(blockTexts(editor)).toEqual(["B", "B", "C", "D"]);
    expect(status()).toBe("Deleted paragraph.");
  });

  it("opens with ArrowDown on the handle, focuses the first enabled item and walks with the arrows", () => {
    const { hover, handle, item } = setup();
    hover(0);
    handle().focus();
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Move down"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Turn into"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Duplicate"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Delete"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Move up"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "End" });
    expect(document.activeElement).toBe(item("Delete"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Home" });
    expect(document.activeElement).toBe(item("Move up"));
  });

  it("closes on Escape and gives the focus back to the handle", () => {
    const { hover, handle } = setup();
    hover(0);
    handle().focus();
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(handle());
  });

  it("closes when the pointer goes elsewhere", () => {
    const { openMenu } = setup();
    openMenu(0);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens from the editor with Alt+Shift+M and moves the caret's block with Alt+Shift+Arrow", () => {
    const { editor, item, status } = setup();
    fireEvent.focusIn(editor.view.dom);
    act(() => {
      editor.commands.setTextSelection(6);
    });
    fireEvent.keyDown(editor.view.dom, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(blockTexts(editor)).toEqual(["A", "B", "D", "C"]);
    expect(status()).toBe("Moved paragraph to position 4 of 4.");
    fireEvent.keyDown(editor.view.dom, { key: "ArrowUp", altKey: true, shiftKey: true });
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
    fireEvent.keyDown(editor.view.dom, { key: "m", code: "KeyM", altKey: true, shiftKey: true });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.activeElement).toBe(item("Move up"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("when moving is not proven safe", () => {
  const live = () => createTestPlanner({ enabled: false, reason: "collaboration-unproven" });

  it("disables Move up and Move down with the reason, and changes nothing when pressed", () => {
    const { editor, openMenu, item, status } = setup({ planner: live() });
    openMenu(1);
    expect(isDisabled(item("Move up"))).toBe(true);
    expect(isDisabled(item("Move down"))).toBe(true);
    expect(screen.getByRole("note").textContent).toMatch(/off while others can edit/);
    expect(item("Move down").getAttribute("aria-describedby")).toBe(screen.getByRole("note").id);
    const before = editor.state.doc;
    fireEvent.click(item("Move down"));
    expect(editor.state.doc).toBe(before);
    expect(status()).toMatch(/off while others can edit/);
  });

  it("keeps Duplicate, Delete and + working: they are ordinary edits", () => {
    const { editor, openMenu, item } = setup({ planner: live() });
    openMenu(1);
    fireEvent.click(item("Duplicate"));
    expect(blockTexts(editor)).toEqual(["A", "B", "B", "C", "D"]);
  });

  it("refuses the shortcut and the drag too", () => {
    const { editor, hover, handle, status } = setup({ planner: live() });
    fireEvent.focusIn(editor.view.dom);
    act(() => {
      editor.commands.setTextSelection(2);
    });
    fireEvent.keyDown(editor.view.dom, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
    expect(status()).toMatch(/off while others can edit/);
    hover(0);
    fireEvent.mouseDown(handle(), { button: 0, clientX: 0, clientY: middleOf(0) });
    fireEvent.mouseMove(window, { clientX: 0, clientY: middleOf(3) });
    expect(document.querySelector("[data-block-drop-line]")).toBeNull();
    fireEvent.mouseUp(window);
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
  });

  it("is off with no planner at all, with the move items disabled as unproven", () => {
    const { openMenu, item } = setup({ planner: null });
    openMenu(1);
    expect(isDisabled(item("Move down"))).toBe(true);
    expect(screen.getByRole("note").textContent).toMatch(/could not be checked/);
  });

  it("refuses a move when the gate closed after the menu opened, and says why", () => {
    const { editor, planner, openMenu, item, status } = setup();
    openMenu(1);
    planner!.gate = { enabled: false, reason: "offline" };
    fireEvent.click(item("Move down"));
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
    expect(status()).toMatch(/needs a connection/);
  });

  it("announces a refused undo of a move", async () => {
    const { editor, status } = setup();
    act(() => {
      editor.view.dom.dispatchEvent(
        new CustomEvent(BLOCK_MOVE_UNDO_REFUSED_EVENT, { detail: { kind: "undo" } }),
      );
    });
    expect(status()).toMatch(/Move the block back with its menu/);
  });
});

describe("dragging the handle", () => {
  const startDrag = (index: number, setupResult: ReturnType<typeof setup>) => {
    setupResult.hover(index);
    fireEvent.mouseDown(setupResult.handle(), { button: 0, clientX: 0, clientY: middleOf(index) });
  };
  const dragTo = (y: number) => fireEvent.mouseMove(window, { clientX: 0, clientY: y });
  const line = () => document.querySelector("[data-block-drop-line]") as HTMLElement | null;

  it("draws the drop line in the nearest gap and moves the block on release", () => {
    const s = setup();
    startDrag(0, s);
    // Below the middle of block 2: the gap before block 3.
    dragTo(middleOf(2) + 8);
    expect(line()).not.toBeNull();
    expect(line()!.style.top).toBe(`${3 * BLOCK_PITCH - 1}px`);
    expect(s.status()).toBe("Drop paragraph at position 3 of 4.");
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["B", "C", "A", "D"]);
    expect(line()).toBeNull();
    expect(s.status()).toBe("Moved paragraph to position 3 of 4.");
  });

  it("does not drag from a plain click: the menu opens instead", () => {
    const s = setup();
    startDrag(1, s);
    fireEvent.mouseUp(window);
    fireEvent.click(s.handle());
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(blockTexts(s.editor)).toEqual(["A", "B", "C", "D"]);
  });

  it("does not open the menu from the click that ends a drag", () => {
    const s = setup();
    startDrag(0, s);
    dragTo(middleOf(2) + 8);
    fireEvent.mouseUp(window);
    fireEvent.click(s.handle());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("cancels on Escape: no move, no line, and it says so", () => {
    const s = setup();
    startDrag(0, s);
    dragTo(middleOf(2) + 8);
    expect(line()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(line()).toBeNull();
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["A", "B", "C", "D"]);
    expect(s.status()).toBe("Move of paragraph cancelled.");
  });

  it("drops nothing when released where the block already is", () => {
    const s = setup();
    startDrag(1, s);
    dragTo(middleOf(1) + 2);
    expect(line()).toBeNull();
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["A", "B", "C", "D"]);
  });

  it("cancels, and moves nothing, when the planner turns off mid-drag", () => {
    const s = setup();
    startDrag(0, s);
    dragTo(middleOf(1) + 8);
    s.planner!.gate = { enabled: false, reason: "collaboration-unproven" };
    dragTo(middleOf(2) + 8);
    expect(line()).toBeNull();
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["A", "B", "C", "D"]);
    expect(s.status()).toMatch(/off while others can edit/);
  });

  it("cancels when the document changed under the gesture (a remote or merged edit)", () => {
    const s = setup();
    startDrag(0, s);
    dragTo(middleOf(1) + 8);
    act(() => {
      s.editor.commands.insertContentAt(endOfFirst(s.editor), " remote");
    });
    dragTo(middleOf(2) + 8);
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["A remote", "B", "C", "D"]);
    expect(s.status()).toMatch(/document changed, so the block was not moved/);
  });

  it("refuses a drop when the gate closes between the last pointer step and the release", () => {
    const s = setup();
    startDrag(0, s);
    dragTo(middleOf(2) + 8);
    s.planner!.gate = { enabled: false, reason: "offline" };
    fireEvent.mouseUp(window);
    expect(blockTexts(s.editor)).toEqual(["A", "B", "C", "D"]);
    expect(s.status()).toMatch(/needs a connection/);
  });

  it("scrolls the container while the pointer rests near its top edge", () => {
    vi.useFakeTimers();
    const editor = createBlockEditor(paragraphs("A", "B", "C", "D"), { guard: true });
    editors.push(editor);
    restore = layoutBlocks(editor);
    const planner = createTestPlanner();
    render(
      <div data-testid="scroller" style={{ overflowY: "auto" }}>
        <BlockControls editor={editor} planner={planner}>
          <div ref={(element) => element?.append(editor.view.dom)} />
        </BlockControls>
      </div>,
    );
    const scroller = screen.getByTestId("scroller");
    let top = 200;
    Object.defineProperty(scroller, "scrollTop", {
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 500));
    const frame = document.querySelector("[data-block-controls-frame]") as HTMLElement;
    fireEvent.mouseMove(frame, { clientY: middleOf(2) });
    fireEvent.mouseDown(screen.getByRole("button", { name: /block actions/i }), {
      button: 0,
      clientX: 0,
      clientY: middleOf(2),
    });
    fireEvent.mouseMove(window, { clientX: 0, clientY: 6 });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(top).toBeLessThan(200);
    const reached = top;
    fireEvent.mouseMove(window, { clientX: 0, clientY: 250 });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(top).toBe(reached);
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("clearly labels in the block menu that a heading moves alone", () => {
    const editor = createBlockEditor([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section" }] },
      { type: "paragraph", content: [{ type: "text", text: "Body" }] },
    ]);
    editors.push(editor);
    restore = layoutBlocks(editor);
    const planner = createTestPlanner();
    render(
      <BlockControls editor={editor} planner={planner}>
        <div ref={(element) => element?.append(editor.view.dom)} />
      </BlockControls>,
    );
    const frame = document.querySelector("[data-block-controls-frame]") as HTMLElement;
    fireEvent.mouseMove(frame, { clientY: middleOf(0) });
    fireEvent.click(screen.getByRole("button", { name: /block actions/i }));
    expect(document.querySelector("[data-block-heading-note]")?.textContent).toMatch(
      /heading alone/i,
    );

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.mouseMove(frame, { clientY: middleOf(1) });
    fireEvent.click(screen.getByRole("button", { name: /block actions/i }));
    expect(document.querySelector("[data-block-heading-note]")).toBeNull();
  });
});

function endOfFirst(editor: Editor): number {
  return editor.state.doc.child(0).nodeSize - 1;
}

const tableContent: JSONContent = {
  type: "table",
  content: [
    {
      type: "tableRow",
      content: ["h1", "h2"].map((value) => ({
        type: "tableHeader",
        content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
      })),
    },
    {
      type: "tableRow",
      content: ["c1", "c2"].map((value) => ({
        type: "tableCell",
        content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
      })),
    },
  ],
};

/** Puts the caret after the given text. */
function caretAfter(editor: Editor, value: string): void {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (node.isText && node.text === value) pos = at + value.length;
  });
  act(() => {
    editor.commands.setTextSelection(pos);
  });
}

const choice = (name: string) => screen.getByRole("menuitemradio", { name });
const describedBy = (element: HTMLElement) =>
  document.getElementById(element.getAttribute("aria-describedby") ?? "")?.textContent;

describe("Turn into", () => {
  const openTypes = (view: ReturnType<typeof setup>, index: number) => {
    view.openMenu(index);
    fireEvent.click(view.item("Turn into"));
  };

  it("lists the types, marks the current one and does not offer it", () => {
    const view = setup();
    openTypes(view, 1);
    expect(screen.getAllByRole("menuitemradio").map((el) => el.textContent)).toEqual([
      "Text",
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Bulleted list",
      "Numbered list",
      "To-do list",
      "Quote",
      "Callout",
      "Code block",
    ]);
    expect(choice("Text").getAttribute("aria-checked")).toBe("true");
    expect(isDisabled(choice("Text"))).toBe(true);
    expect(choice("Quote").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(choice("Text"));
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("converts the menu's block, not the caret's, announces it and undoes in one step", () => {
    const view = setup();
    caretAfter(view.editor, "A");
    openTypes(view, 2);
    fireEvent.click(choice("To-do list"));
    expect(view.editor.state.doc.child(2).type.name).toBe("taskList");
    expect(view.editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(view.status()).toBe("Turned paragraph into To-do list.");
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => {
      view.editor.commands.undo();
    });
    expect(view.editor.state.doc.child(2).type.name).toBe("paragraph");
  });

  it("is walked with the keyboard: Right opens it, Left and Escape go back", () => {
    const view = setup();
    view.hover(0);
    view.handle().focus();
    fireEvent.keyDown(view.handle(), { key: "ArrowDown" });
    view.item("Turn into").focus();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowRight" });
    // The first type that can be chosen; "Text" is what the block already is.
    expect(document.activeElement).toBe(choice("Heading 1"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(choice("Heading 2"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(view.item("Turn into"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(document.activeElement).toBe(view.item("Turn into"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(view.handle());
  });

  it("has a way back for touch", () => {
    const view = setup();
    openTypes(view, 0);
    fireEvent.click(view.item("Back"));
    expect(view.item("Duplicate")).toBeTruthy();
  });

  it("disables a type that cannot hold the content, with the reason", () => {
    const view = setup({
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "see " },
            { type: "wikiLink", attrs: { key: "other" } },
          ],
        },
      ],
    });
    openTypes(view, 0);
    expect(isDisabled(choice("Code block"))).toBe(true);
    expect(describedBy(choice("Code block"))).toBe("A code block can only hold plain text.");
    fireEvent.click(choice("Code block"));
    expect(view.editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(isDisabled(choice("Quote"))).toBe(false);
  });

  it("is not offered for a table or a divider", () => {
    const view = setup({ content: [tableContent, { type: "horizontalRule" }] });
    view.openMenu(0);
    expect(screen.queryByRole("menuitem", { name: "Turn into" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    view.openMenu(1);
    expect(screen.queryByRole("menuitem", { name: "Turn into" })).toBeNull();
  });
});

describe("table actions in the block menu", () => {
  const rows = (editor: Editor) => editor.state.doc.child(1).childCount;
  const columns = (editor: Editor) => editor.state.doc.child(1).child(0).childCount;
  const content = [...paragraphs("before"), tableContent];
  const absent = () => screen.queryByRole("menuitem", { name: "Insert row below" });

  it("are offered only while the caret is in that table", () => {
    const view = setup({ content });
    view.openMenu(1);
    expect(absent()).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    caretAfter(view.editor, "c1");
    view.openMenu(0);
    expect(absent()).toBeNull();
  });

  it("insert and delete beside the caret's cell, close the menu and announce", () => {
    const view = setup({ content });
    const run = (name: string) => {
      view.openMenu(1);
      fireEvent.click(view.item(name));
      expect(screen.queryByRole("menu")).toBeNull();
    };
    caretAfter(view.editor, "c1");
    run("Insert row below");
    expect(rows(view.editor)).toBe(3);
    expect(view.status()).toBe("Added a row.");
    run("Insert column right");
    expect(columns(view.editor)).toBe(3);
    expect(view.status()).toBe("Added a column.");
    run("Delete column");
    expect(columns(view.editor)).toBe(2);
    run("Delete row");
    expect(rows(view.editor)).toBe(2);
    expect(view.status()).toBe("Deleted a row.");
    // The caret stayed in the table, so the actions are still there.
    view.openMenu(1);
    expect(absent()).not.toBeNull();
  });

  it("say why the header row and the last body row stay", () => {
    const view = setup({ content });
    caretAfter(view.editor, "h1");
    view.openMenu(1);
    expect(isDisabled(view.item("Delete row"))).toBe(true);
    expect(describedBy(view.item("Delete row"))).toBe("The header row cannot be deleted.");
    expect(isDisabled(view.item("Delete column"))).toBe(false);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    caretAfter(view.editor, "c2");
    view.openMenu(1);
    expect(describedBy(view.item("Delete row"))).toBe("A table keeps at least one body row.");
    fireEvent.click(view.item("Delete row"));
    expect(rows(view.editor)).toBe(2);
  });
});
