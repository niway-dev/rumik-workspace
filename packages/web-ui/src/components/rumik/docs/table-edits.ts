/**
 * Adding and removing the rows and columns of a table, for the edge controls (`table-controls.tsx`)
 * and the block menu. Each edit takes the table's position, so it works with the caret outside the
 * table, and is one transaction in its own history group.
 *
 * Every edit keeps the only table Markdown can write: one header row of `tableHeader`, then rows of
 * `tableCell`, the same number of cells in each, one paragraph per cell and no spans.
 */
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

export type TableEdit =
  /** A new body row before row `at`; `at` equal to the row count appends it. */
  | { kind: "insertRow"; at: number }
  | { kind: "insertColumn"; at: number }
  | { kind: "deleteRow"; at: number }
  | { kind: "deleteColumn"; at: number }
  /** Appends `delta` rows, or removes up to `-delta` empty ones from the end. */
  | { kind: "resizeRows"; delta: number }
  | { kind: "resizeColumns"; delta: number };

export type TableRefusal =
  | "read-only"
  | "no-table"
  | "merged-cells"
  | "header-row"
  | "last-row"
  | "last-column"
  | "out-of-range"
  | "nothing-to-remove";

export type TableEditResult =
  | { ok: true; rows: number; columns: number }
  | { ok: false; reason: TableRefusal };

/** A cell of a table: the table's position and the cell's row and column in it. */
export type TableCellRef = { pos: number; row: number; column: number };

export const columnCount = (table: ProseMirrorNode): number => table.firstChild?.childCount ?? 0;

/** Whether every cell is one row by one column and every row is as wide as the header. */
export function isGridTable(table: ProseMirrorNode): boolean {
  const width = columnCount(table);
  for (let r = 0; r < table.childCount; r += 1) {
    const row = table.child(r);
    if (row.childCount !== width) return false;
    for (let c = 0; c < row.childCount; c += 1) {
      const { colspan, rowspan } = row.child(c).attrs;
      if (colspan !== 1 || rowspan !== 1) return false;
    }
  }
  return true;
}

const isEmptyCell = (cell: ProseMirrorNode): boolean =>
  cell.childCount === 1 && cell.child(0).content.size === 0;

/** How many rows can go from the end: empty ones, never the header or the first body row. */
export function removableRows(table: ProseMirrorNode): number {
  let count = 0;
  for (let r = table.childCount - 1; r >= 2; r -= 1) {
    const row = table.child(r);
    for (let c = 0; c < row.childCount; c += 1) if (!isEmptyCell(row.child(c))) return count;
    count += 1;
  }
  return count;
}

/** How many columns can go from the end: empty in every row, header included, never the first. */
export function removableColumns(table: ProseMirrorNode): number {
  let count = 0;
  for (let c = columnCount(table) - 1; c >= 1; c -= 1) {
    for (let r = 0; r < table.childCount; r += 1) {
      const row = table.child(r);
      if (c >= row.childCount || !isEmptyCell(row.child(c))) return count;
    }
    count += 1;
  }
  return count;
}

/** The position of row `r`, and of cell `c` in it (`c` equal to the width is the row's end). */
function rowPos(table: ProseMirrorNode, tablePos: number, r: number): number {
  let pos = tablePos + 1;
  for (let i = 0; i < r; i += 1) pos += table.child(i).nodeSize;
  return pos;
}

function cellPos(table: ProseMirrorNode, tablePos: number, r: number, c: number): number {
  const row = table.child(r);
  let pos = rowPos(table, tablePos, r) + 1;
  for (let i = 0; i < c; i += 1) pos += row.child(i).nodeSize;
  return pos;
}

/** The innermost table cell that holds the selection. */
export function selectionCell(state: EditorState): (TableCellRef & { depth: number }) | null {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.spec.tableRole !== "table") continue;
    if ($from.depth < depth + 2) return null;
    return {
      pos: $from.before(depth),
      row: $from.index(depth),
      column: $from.index(depth + 1),
      depth,
    };
  }
  return null;
}

/** The caret's cell when the top-level block `index` is the table that holds it. */
export function caretInTable(editor: Editor, index: number): TableCellRef | null {
  const cell = selectionCell(editor.state);
  if (cell === null || cell.depth !== 1) return null;
  if (editor.state.selection.$from.index(0) !== index) return null;
  return { pos: cell.pos, row: cell.row, column: cell.column };
}

/** Puts the caret at the end of the cell's text. */
export function selectCell(tr: Transaction, { pos, row, column }: TableCellRef): void {
  const table = tr.doc.nodeAt(pos);
  if (table === null) return;
  const start = cellPos(table, pos, row, column);
  const paragraph = table.child(row).child(column).firstChild;
  tr.setSelection(TextSelection.create(tr.doc, start + 2 + (paragraph?.content.size ?? 0)));
}

function insertRows(tr: Transaction, pos: number, at: number, count: number): boolean {
  const table = tr.doc.nodeAt(pos);
  const { tableRow, tableCell } = tr.doc.type.schema.nodes;
  if (table === null || !tableRow || !tableCell) return false;
  const rows: ProseMirrorNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const cells: ProseMirrorNode[] = [];
    for (let c = 0; c < columnCount(table); c += 1) {
      const cell = tableCell.createAndFill();
      if (cell) cells.push(cell);
    }
    rows.push(tableRow.create(null, cells));
  }
  tr.insert(rowPos(table, pos, at), rows);
  return true;
}

function insertColumns(tr: Transaction, pos: number, at: number, count: number): boolean {
  const table = tr.doc.nodeAt(pos);
  const { tableCell, tableHeader } = tr.doc.type.schema.nodes;
  if (table === null || !tableCell || !tableHeader) return false;
  // Last row first, so the positions of the rows above stay where they are.
  for (let r = table.childCount - 1; r >= 0; r -= 1) {
    const type = r === 0 ? tableHeader : tableCell;
    const cells: ProseMirrorNode[] = [];
    for (let i = 0; i < count; i += 1) {
      const cell = type.createAndFill();
      if (cell) cells.push(cell);
    }
    tr.insert(cellPos(table, pos, r, at), cells);
  }
  return true;
}

function deleteRows(tr: Transaction, pos: number, at: number, count: number): void {
  const table = tr.doc.nodeAt(pos);
  if (table === null) return;
  tr.delete(rowPos(table, pos, at), rowPos(table, pos, at + count));
}

function deleteColumns(tr: Transaction, pos: number, at: number, count: number): void {
  const table = tr.doc.nodeAt(pos);
  if (table === null) return;
  for (let r = table.childCount - 1; r >= 0; r -= 1) {
    tr.delete(cellPos(table, pos, r, at), cellPos(table, pos, r, at + count));
  }
}

/** Why the edit cannot be made on this table, or how it changes it. */
type Plan =
  | TableRefusal
  | { axis: "row" | "column"; change: "insert" | "delete"; at: number; count: number };

function plan(table: ProseMirrorNode, edit: TableEdit): Plan {
  const rows = table.childCount;
  const columns = columnCount(table);
  switch (edit.kind) {
    case "insertRow":
      if (edit.at === 0) return "header-row";
      if (edit.at < 0 || edit.at > rows) return "out-of-range";
      return { axis: "row", change: "insert", at: edit.at, count: 1 };
    case "insertColumn":
      if (edit.at < 0 || edit.at > columns) return "out-of-range";
      return { axis: "column", change: "insert", at: edit.at, count: 1 };
    case "deleteRow":
      if (edit.at === 0) return "header-row";
      if (edit.at < 0 || edit.at >= rows) return "out-of-range";
      if (rows <= 2) return "last-row";
      return { axis: "row", change: "delete", at: edit.at, count: 1 };
    case "deleteColumn":
      if (edit.at < 0 || edit.at >= columns) return "out-of-range";
      if (columns <= 1) return "last-column";
      return { axis: "column", change: "delete", at: edit.at, count: 1 };
    case "resizeRows":
    case "resizeColumns": {
      const axis = edit.kind === "resizeRows" ? "row" : "column";
      const size = axis === "row" ? rows : columns;
      if (edit.delta > 0) return { axis, change: "insert", at: size, count: edit.delta };
      const removable = axis === "row" ? removableRows(table) : removableColumns(table);
      const count = Math.min(-edit.delta, removable);
      if (count <= 0) return "nothing-to-remove";
      return { axis, change: "delete", at: size - count, count };
    }
  }
}

/** Where the caret goes after the edit, when it was in this table. `null` keeps the mapped one. */
function caretAfter(
  before: TableCellRef,
  edit: TableEdit,
  rows: number,
  columns: number,
): TableCellRef | null {
  const { pos } = before;
  switch (edit.kind) {
    case "insertRow":
      return { pos, row: edit.at, column: before.column };
    case "insertColumn":
      return { pos, row: before.row, column: edit.at };
    case "deleteRow":
    case "deleteColumn":
      return {
        pos,
        row: Math.min(before.row, rows - 1),
        column: Math.min(before.column, columns - 1),
      };
    default:
      // Dragging an edge leaves the caret where it is, unless its cell is gone.
      if (before.row < rows && before.column < columns) return null;
      return {
        pos,
        row: Math.min(before.row, rows - 1),
        column: Math.min(before.column, columns - 1),
      };
  }
}

/** Why the edit cannot be made on this table, or null when it can. */
export function tableEditRefusal(table: ProseMirrorNode, edit: TableEdit): TableRefusal | null {
  if (!isGridTable(table)) return "merged-cells";
  const planned = plan(table, edit);
  return typeof planned === "string" ? planned : null;
}

/** Makes one edit to the table at `pos`: one undo step. */
export function editTable(editor: Editor, pos: number, edit: TableEdit): TableEditResult {
  if (!editor.isEditable) return { ok: false, reason: "read-only" };
  const { view } = editor;
  const table = view.state.doc.nodeAt(pos);
  if (table === null || table.type.spec.tableRole !== "table") {
    return { ok: false, reason: "no-table" };
  }
  if (!isGridTable(table)) return { ok: false, reason: "merged-cells" };
  const planned = plan(table, edit);
  if (typeof planned === "string") return { ok: false, reason: planned };

  const selected = selectionCell(view.state);
  const tr = closeHistory(view.state.tr);
  const { axis, change, at, count } = planned;
  if (change === "insert") {
    const insert = axis === "row" ? insertRows : insertColumns;
    if (!insert(tr, pos, at, count)) return { ok: false, reason: "no-table" };
  } else {
    (axis === "row" ? deleteRows : deleteColumns)(tr, pos, at, count);
  }
  const edited = tr.doc.nodeAt(pos);
  if (edited === null) return { ok: false, reason: "no-table" };
  const rows = edited.childCount;
  const columns = columnCount(edited);
  if (selected !== null && selected.pos === pos) {
    const target = caretAfter(selected, edit, rows, columns);
    if (target !== null) selectCell(tr, target);
  }
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  return { ok: true, rows, columns };
}
