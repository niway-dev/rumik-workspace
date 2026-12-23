import { act, fireEvent, render, screen } from "@testing-library/react";
import { EditorContent, type Editor, type JSONContent } from "@tiptap/react";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createEditor, mockLayout, paragraph } from "./editor-test-helpers";
import { TableControls } from "./table-controls";

const ROW_BUTTON = "Click to add a row, drag to add or remove rows";
const COLUMN_BUTTON = "Click to add a column, drag to add or remove columns";
const TABLE_TOP = 100;
const ROW = 40;
const WIDTH = 200;

const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((values, row) => ({
    type: "tableRow",
    content: values.map((value) => ({
      type: row === 0 ? "tableHeader" : "tableCell",
      content: [paragraph(value === "" ? undefined : value)],
    })),
  })),
});

/** jsdom has no layout: tables are 200 wide, rows 40 tall, from y = 100. */
function layoutTables(): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.tagName === "TABLE" || this.classList.contains("tableWrapper")) {
        const rows = this.querySelectorAll("tr").length;
        return new DOMRect(0, TABLE_TOP, WIDTH, rows * ROW);
      }
      const row = this.closest("tr");
      const owner = this.closest("table");
      if (row && owner) {
        const top = TABLE_TOP + Array.from(owner.querySelectorAll("tr")).indexOf(row) * ROW;
        if (this === row) return new DOMRect(0, top, WIDTH, ROW);
        const width = WIDTH / row.children.length;
        const left = Array.from(row.children).indexOf(this) * width;
        return new DOMRect(left, top, width, ROW);
      }
      return new DOMRect(0, 0, 0, 0);
    },
  );
}

/** The animation frames asked for and not run yet. */
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
const nextFrame = () =>
  act(() => {
    const due = [...frames.values()];
    frames.clear();
    for (const run of due) run(0);
  });
/** Moves the pointer and lets the frame that looks under it run. */
function move(target: Element, clientX: number, clientY: number): void {
  fireEvent.mouseMove(target, { clientX, clientY });
  nextFrame();
}

beforeAll(mockLayout);
beforeEach(() => {
  frames.clear();
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    frames.set(++frameId, run);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(
  content: JSONContent[],
  options: { editable?: boolean; onRender?: ProfilerOnRenderCallback } = {},
) {
  layoutTables();
  const editor = createEditor(content, {}, options.editable ?? true);
  render(
    <div>
      <EditorContent editor={editor} />
      <Profiler id="controls" onRender={options.onRender ?? (() => {})}>
        <TableControls editor={editor} />
      </Profiler>
    </div>,
  );
  // Creating the editor asks for a frame to focus it: these tests focus it themselves.
  frames.clear();
  return editor;
}

/** Puts the caret in the first cell of the first table and focuses the editor. */
function enterTable(editor: Editor): void {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (pos === -1 && node.type.name === "tableHeader") pos = at;
  });
  act(() => {
    fireEvent.focus(editor.view.dom);
    editor.commands.setTextSelection(pos + 2);
  });
}

const rows = (editor: Editor): string[][] => {
  const found: string[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "tableRow") return true;
    const cells: string[] = [];
    node.forEach((cell) => cells.push(cell.textContent));
    found.push(cells);
    return false;
  });
  return found;
};

const rowButton = () => screen.queryByRole("button", { name: ROW_BUTTON });
const columnButton = () => screen.queryByRole("button", { name: COLUMN_BUTTON });
const status = () => document.querySelector("[data-table-announcer]")?.textContent;

/** Presses a bar's button and moves the pointer by (dx, dy) without releasing it. */
function drag(button: HTMLElement, dx: number, dy: number): void {
  fireEvent.mouseDown(button, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.mouseMove(window, { buttons: 1, clientX: 10 + dx, clientY: 10 + dy });
}
const release = () => fireEvent.mouseUp(window);
const preview = () => document.querySelector("[data-table-preview]");

describe("table edge controls", () => {
  it("shows both bars while the caret is in a table", () => {
    const editor = setup([table(["a", "b"], ["1", "2"]), paragraph("after")]);
    expect(rowButton()).toBeNull();
    enterTable(editor);
    expect(rowButton()).not.toBeNull();
    expect(columnButton()).not.toBeNull();
    act(() => {
      editor.commands.focus("end");
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    expect(rowButton()).toBeNull();
    expect(columnButton()).toBeNull();
  });

  it("draws nothing in a read-only editor", () => {
    const editor = setup([table(["a"], ["1"])], { editable: false });
    move(editor.view.dom, 40, TABLE_TOP + 2 * ROW + 6);
    expect(document.querySelector("[data-table-controls]")).toBeNull();
    enterTable(editor);
    expect(document.querySelector("[data-table-controls]")).toBeNull();
  });

  it("shows the bar of the edge the pointer is near", () => {
    const editor = setup([table(["a", "b"], ["1", "2"])]);
    move(editor.view.dom, 40, TABLE_TOP + 2 * ROW + 6);
    expect(rowButton()).not.toBeNull();
    expect(columnButton()).toBeNull();
    move(editor.view.dom, WIDTH + 8, TABLE_TOP + 10);
    expect(columnButton()).not.toBeNull();
    expect(rowButton()).toBeNull();
    move(editor.view.dom, 500, 900);
    expect(columnButton()).toBeNull();
  });

  it("adds a row or a column with a click, each as one undo step", () => {
    const editor = setup([table(["a", "b"], ["1", "2"])]);
    enterTable(editor);
    fireEvent.click(rowButton()!);
    expect(rows(editor)).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["", ""],
    ]);
    expect(status()).toBe("Added a row.");
    fireEvent.click(columnButton()!);
    expect(rows(editor)[0]).toEqual(["a", "b", ""]);
    expect(status()).toBe("Added a column.");
    act(() => {
      editor.commands.undo();
    });
    expect(rows(editor)).toHaveLength(3);
    expect(rows(editor)[0]).toEqual(["a", "b"]);
  });

  it("previews a drag without touching the document and writes it once on release", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    const before = editor.state.doc;
    drag(rowButton()!, 0, 3 * ROW);
    expect(editor.state.doc).toBe(before);
    expect(preview()?.textContent).toContain("+3 rows");
    release();
    // The click that follows the release must not add one more.
    fireEvent.click(rowButton()!);
    expect(rows(editor)).toHaveLength(5);
    expect(preview()).toBeNull();
    expect(status()).toBe("Added 3 rows.");
    act(() => {
      editor.commands.undo();
    });
    expect(rows(editor)).toEqual([["a"], ["1"]]);
  });

  it("removes only empty rows from the end when dragged back", () => {
    const editor = setup([table(["a"], ["1"], [""], [""])]);
    enterTable(editor);
    drag(rowButton()!, 0, -10 * ROW);
    expect(preview()?.textContent).toContain("−2 rows");
    release();
    expect(rows(editor)).toEqual([["a"], ["1"]]);
    expect(status()).toBe("Removed 2 rows.");
  });

  it("adds columns with a sideways drag", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    drag(columnButton()!, 2 * WIDTH, 0);
    expect(preview()?.textContent).toContain("+2 columns");
    release();
    expect(rows(editor)[0]).toEqual(["a", "", ""]);
  });

  it("drops the preview on Escape and changes nothing", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    const before = editor.state.doc;
    drag(rowButton()!, 0, 2 * ROW);
    fireEvent.keyDown(window, { key: "Escape" });
    release();
    expect(editor.state.doc).toBe(before);
    expect(preview()).toBeNull();
  });

  it("cancels a drag when the document changes under it", () => {
    const editor = setup([table(["a"], ["1"]), paragraph("after")]);
    enterTable(editor);
    drag(rowButton()!, 0, 2 * ROW);
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, paragraph("remote"));
    });
    expect(preview()).toBeNull();
    release();
    expect(rows(editor)).toHaveLength(2);
  });

  it("hides the bars when the writer clicks somewhere else", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(rowButton()).toBeNull();
  });

  it.each([
    ["the window loses focus", () => fireEvent.blur(window)],
    ["a context menu opens", () => fireEvent.contextMenu(window)],
    [
      "the pointer moves with no button held",
      () => fireEvent.mouseMove(window, { buttons: 0, clientX: 10, clientY: 10 + 3 * ROW }),
    ],
  ])("drops a drag when %s, and the bar still works afterwards", (_, interrupt) => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    drag(rowButton()!, 0, 2 * ROW);
    act(() => {
      interrupt();
    });
    expect(preview()).toBeNull();
    release();
    expect(rows(editor)).toHaveLength(2);
    // No mousedown comes before a key's click: the key itself has to end the suppression.
    fireEvent.keyDown(rowButton()!, { key: "Enter" });
    fireEvent.click(rowButton()!);
    expect(rows(editor)).toHaveLength(3);
  });

  it("takes the next press after a drag that lost the window", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    drag(rowButton()!, 0, 2 * ROW);
    act(() => {
      fireEvent.blur(window);
    });
    fireEvent.mouseDown(rowButton()!, { button: 0 });
    release();
    fireEvent.click(rowButton()!);
    expect(rows(editor)).toHaveLength(3);
  });

  it("does not render again for typing in a document with no table", () => {
    const onRender = vi.fn();
    const editor = setup([paragraph("plain")], { onRender });
    act(() => {
      fireEvent.focus(editor.view.dom);
      editor.commands.setTextSelection(3);
    });
    onRender.mockClear();
    for (const letter of "typing") {
      act(() => {
        editor.commands.insertContent(letter);
      });
    }
    expect(onRender).not.toHaveBeenCalled();
  });

  it("does not render again for typing that leaves the table's bars where they are", () => {
    const onRender = vi.fn();
    const editor = setup([table(["a"], ["1"])], { onRender });
    enterTable(editor);
    onRender.mockClear();
    act(() => {
      editor.commands.insertContent("more");
    });
    expect(onRender).not.toHaveBeenCalled();
    expect(rowButton()).not.toBeNull();
  });

  it("follows the editor between read-only and editable", () => {
    const editor = setup([table(["a"], ["1"])]);
    enterTable(editor);
    act(() => editor.setEditable(false));
    expect(rowButton()).toBeNull();
    act(() => editor.setEditable(true));
    enterTable(editor);
    expect(rowButton()).not.toBeNull();
  });

  it("reads no layout for a pointer moving over a document with no table", () => {
    const editor = setup([paragraph("plain")]);
    const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    reads.mockClear();
    move(editor.view.dom, 40, 40);
    expect(reads).not.toHaveBeenCalled();
  });

  it("looks under the pointer once a frame, at the last place it was", () => {
    const editor = setup([table(["a"], ["1"]), paragraph("between"), table(["b"], ["2"])]);
    const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    reads.mockClear();
    for (let x = 1; x <= 5; x += 1) {
      fireEvent.mouseMove(editor.view.dom, { clientX: x, clientY: 900 });
    }
    fireEvent.mouseMove(editor.view.dom, { clientX: 40, clientY: TABLE_TOP + 2 * ROW + 6 });
    expect(reads).not.toHaveBeenCalled();
    expect(frames.size).toBe(1);
    nextFrame();
    expect(rowButton()).not.toBeNull();
  });

  it("measures the rows of no table the pointer is away from", () => {
    const editor = setup([table(["a"], ["1"], ["2"], ["3"])]);
    const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    reads.mockClear();
    move(editor.view.dom, 500, 900);
    const read = reads.mock.contexts as HTMLElement[];
    expect(read.filter((element) => element.closest("tr") !== null)).toEqual([]);
  });
});
