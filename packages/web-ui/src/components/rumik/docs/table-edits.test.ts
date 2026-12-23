import type { Editor, JSONContent } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { createEditor, paragraph } from "./editor-test-helpers";
import { roundTrip } from "./markdown-round-trip-test-kit";
import { caretInTable, editTable, removableColumns, removableRows } from "./table-edits";

const cell = (type: "tableHeader" | "tableCell", text: string): JSONContent => ({
  type,
  content: [paragraph(text === "" ? undefined : text)],
});

/** A table from its texts; the first row is the header. */
const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((values, row) => ({
    type: "tableRow",
    content: values.map((value) => cell(row === 0 ? "tableHeader" : "tableCell", value)),
  })),
});

const editorWith = (...content: JSONContent[]) => createEditor(content);

/** The position of the first table, wherever it is nested. */
function tablePos(editor: Editor): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found === -1 && node.type.name === "table") found = pos;
    return found === -1;
  });
  return found;
}

/** The first table as `[type:text, ...]` per row. */
function shape(editor: Editor): string[][] {
  const node = editor.state.doc.nodeAt(tablePos(editor));
  const rows: string[][] = [];
  node?.forEach((row) => {
    const cells: string[] = [];
    row.forEach((c) => cells.push(`${c.type.name === "tableHeader" ? "h" : "c"}:${c.textContent}`));
    rows.push(cells);
  });
  return rows;
}

function expectSurvivesMarkdown(editor: Editor): void {
  const [held, reopened] = roundTrip(editor);
  expect(reopened).toEqual(held);
}

/** Puts the caret at the end of the text of cell (row, column) of the first table. */
function caretAt(editor: Editor, row: number, column: number): void {
  let pos = tablePos(editor);
  const node = editor.state.doc.nodeAt(pos);
  if (!node) throw new Error("no table");
  pos += 1;
  for (let r = 0; r < row; r += 1) pos += node.child(r).nodeSize;
  pos += 1;
  for (let c = 0; c < column; c += 1) pos += node.child(row).child(c).nodeSize;
  editor.commands.setTextSelection(pos + 2 + node.child(row).child(column).textContent.length);
}

const caretCell = (editor: Editor) => editor.state.selection.$from.parent.textContent;

describe("editing a table", () => {
  it("adds a row of plain cells, also under a header-only table", () => {
    const editor = editorWith(table(["a", "b"]));
    expect(editTable(editor, tablePos(editor), { kind: "insertRow", at: 1 }).ok).toBe(true);
    expect(shape(editor)).toEqual([
      ["h:a", "h:b"],
      ["c:", "c:"],
    ]);
    expectSurvivesMarkdown(editor);
  });

  it("adds a column with a header cell on top, also to a header-only table", () => {
    const editor = editorWith(table(["a", "b"]));
    editTable(editor, tablePos(editor), { kind: "insertColumn", at: 2 });
    expect(shape(editor)).toEqual([["h:a", "h:b", "h:"]]);
    expectSurvivesMarkdown(editor);
  });

  it("adds a column in the middle of every row", () => {
    const editor = editorWith(table(["a", "b"], ["1", "2"], ["3", "4"]));
    editTable(editor, tablePos(editor), { kind: "insertColumn", at: 1 });
    expect(shape(editor)).toEqual([
      ["h:a", "h:", "h:b"],
      ["c:1", "c:", "c:2"],
      ["c:3", "c:", "c:4"],
    ]);
    expectSurvivesMarkdown(editor);
  });

  it("deletes a body row and a column, and keeps the header row first", () => {
    const editor = editorWith(table(["a", "b"], ["1", "2"], ["3", "4"]));
    editTable(editor, tablePos(editor), { kind: "deleteRow", at: 1 });
    editTable(editor, tablePos(editor), { kind: "deleteColumn", at: 0 });
    expect(shape(editor)).toEqual([["h:b"], ["c:4"]]);
    expectSurvivesMarkdown(editor);
  });

  it("refuses to delete the header row, the last body row and the last column", () => {
    const editor = editorWith(table(["a"], ["1"]));
    const pos = tablePos(editor);
    expect(editTable(editor, pos, { kind: "deleteRow", at: 0 })).toEqual({
      ok: false,
      reason: "header-row",
    });
    expect(editTable(editor, pos, { kind: "deleteRow", at: 1 })).toEqual({
      ok: false,
      reason: "last-row",
    });
    expect(editTable(editor, pos, { kind: "deleteColumn", at: 0 })).toEqual({
      ok: false,
      reason: "last-column",
    });
    expect(shape(editor)).toEqual([["h:a"], ["c:1"]]);
  });

  it("refuses a table with merged cells", () => {
    const merged: JSONContent = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [{ type: "tableHeader", attrs: { colspan: 2 }, content: [paragraph("a")] }],
        },
        { type: "tableRow", content: [cell("tableCell", "1"), cell("tableCell", "2")] },
      ],
    };
    const editor = editorWith(merged);
    expect(editTable(editor, tablePos(editor), { kind: "insertRow", at: 2 })).toEqual({
      ok: false,
      reason: "merged-cells",
    });
  });

  it("does nothing in a read-only editor", () => {
    const editor = createEditor([table(["a"], ["1"])], {}, false);
    expect(editTable(editor, tablePos(editor), { kind: "insertRow", at: 2 })).toEqual({
      ok: false,
      reason: "read-only",
    });
  });

  it("edits a table nested in a quote", () => {
    const editor = editorWith({ type: "blockquote", content: [table(["a"], ["1"])] });
    editTable(editor, tablePos(editor), { kind: "insertRow", at: 2 });
    expect(shape(editor)).toHaveLength(3);
    expectSurvivesMarkdown(editor);
  });

  it("removes only trailing empty rows and columns, never the last body row", () => {
    const editor = editorWith(table(["a", "", ""], ["1", "", ""], ["", "", ""], ["", "", ""]));
    const node = editor.state.doc.nodeAt(tablePos(editor));
    if (!node) throw new Error("no table");
    expect(removableRows(node)).toBe(2);
    expect(removableColumns(node)).toBe(2);
    editTable(editor, tablePos(editor), { kind: "resizeRows", delta: -10 });
    editTable(editor, tablePos(editor), { kind: "resizeColumns", delta: -10 });
    expect(shape(editor)).toEqual([["h:a"], ["c:1"]]);
    expectSurvivesMarkdown(editor);
  });

  it("keeps one body row and one column when every cell is empty", () => {
    const editor = editorWith(table(["", ""], ["", ""], ["", ""]));
    editTable(editor, tablePos(editor), { kind: "resizeRows", delta: -5 });
    editTable(editor, tablePos(editor), { kind: "resizeColumns", delta: -5 });
    expect(shape(editor)).toEqual([["h:"], ["c:"]]);
  });

  it("does not remove a column whose only text is its header", () => {
    const editor = editorWith(table(["a", "title"], ["1", ""]));
    const result = editTable(editor, tablePos(editor), { kind: "resizeColumns", delta: -1 });
    expect(result).toEqual({ ok: false, reason: "nothing-to-remove" });
  });

  it("adds several rows and columns as one undo step", () => {
    const editor = editorWith(table(["a"], ["1"]));
    editor.commands.insertContentAt(editor.state.doc.content.size, paragraph("before"));
    editTable(editor, tablePos(editor), { kind: "resizeRows", delta: 3 });
    expect(shape(editor)).toHaveLength(5);
    editor.commands.undo();
    expect(shape(editor)).toEqual([["h:a"], ["c:1"]]);
    expect(editor.state.doc.textContent).toContain("before");
  });

  it("leaves the caret in its cell, and in the table when its cell is removed", () => {
    const editor = editorWith(table(["a", ""], ["1", ""], ["", ""]));
    caretAt(editor, 1, 0);
    editTable(editor, tablePos(editor), { kind: "resizeRows", delta: 1 });
    expect(caretCell(editor)).toBe("1");
    caretAt(editor, 3, 1);
    editTable(editor, tablePos(editor), { kind: "resizeRows", delta: -2 });
    expect(caretInTable(editor, 0)).toEqual({ pos: tablePos(editor), row: 1, column: 1 });
    editTable(editor, tablePos(editor), { kind: "resizeColumns", delta: -1 });
    expect(caretInTable(editor, 0)).toEqual({ pos: tablePos(editor), row: 1, column: 0 });
  });

  it("knows the caret's cell only for the block that holds it", () => {
    const editor = editorWith(paragraph("x"), table(["a", "b"], ["1", "2"]));
    caretAt(editor, 1, 1);
    expect(caretInTable(editor, 1)).toEqual({ pos: tablePos(editor), row: 1, column: 1 });
    expect(caretInTable(editor, 0)).toBeNull();
    editor.commands.setTextSelection(1);
    expect(caretInTable(editor, 1)).toBeNull();
  });
});
