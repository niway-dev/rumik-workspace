/**
 * The edge controls of a table in the Docs page editor: a thin `+` bar under the table and one at
 * its right edge. A click adds one row or column; a drag previews several, or the removal of empty
 * ones, in this overlay and writes the document once, on release. They show for the edge the
 * pointer is near and while the caret is in the table, and only in an editable editor.
 *
 *   <TableControls editor={editor} />   // inside a positioned ancestor of the editor
 *
 * The overlay draws over the editor and never wraps it, so the editor's DOM is not remounted.
 * Deleting a row or column that has content is in the block menu (block-controls.tsx).
 */
import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  editTable,
  isGridTable,
  removableColumns,
  removableRows,
  selectionCell,
} from "./table-edits";

type Axis = "row" | "column";
const BOTH: readonly Axis[] = ["row", "column"];

/** How far past an edge the pointer still counts as near it, in px. */
const REACH = 24;
/** The thickness of a bar, on a fine and on a coarse pointer. */
const BAR = 18;
const COARSE_BAR = 28;
/** How wide the column bar is here, to keep it on screen. */
const barWidth = () =>
  window.matchMedia?.("(pointer: coarse)").matches === true ? COARSE_BAR : BAR;
/** Movement before a press on a bar is a drag and not a click. */
const DRAG_THRESHOLD = 4;
/** The most rows or columns one drag can add. */
const MOST_ADDED = 50;
const MIN_ROW_STEP = 24;
const MIN_COLUMN_STEP = 40;

export type TableControlsLabels = {
  addRow: string;
  addColumn: string;
  /** The count shown beside the preview of a drag: `+2 rows`, `−1 column`. */
  preview(axis: Axis, delta: number): string;
  added(axis: Axis, count: number): string;
  removed(axis: Axis, count: number): string;
  refused: string;
};

const many = (axis: Axis, count: number) => (count === 1 ? axis : `${axis}s`);

export const DEFAULT_TABLE_CONTROLS_LABELS: TableControlsLabels = {
  addRow: "Click to add a row, drag to add or remove rows",
  addColumn: "Click to add a column, drag to add or remove columns",
  preview: (axis, delta) =>
    `${delta > 0 ? "+" : "−"}${Math.abs(delta)} ${many(axis, Math.abs(delta))}`,
  added: (axis, count) => (count === 1 ? `Added a ${axis}.` : `Added ${count} ${axis}s.`),
  removed: (axis, count) => (count === 1 ? `Removed a ${axis}.` : `Removed ${count} ${axis}s.`),
  refused: "The table was not changed.",
};

/** A box in viewport coordinates, or relative to the overlay once measured. */
type Box = { left: number; top: number; right: number; bottom: number };

/** The visible part of a table: a wide one scrolls inside its wrapper. */
function visibleFrame(table: HTMLTableElement) {
  const own = table.getBoundingClientRect();
  const wrapper = (table.closest(".tableWrapper") ?? table).getBoundingClientRect();
  return {
    left: Math.max(own.left, wrapper.left),
    right: Math.min(own.right, wrapper.right),
    top: own.top,
    bottom: own.bottom,
    /** Under the wrapper's scroll bar, when it has one. */
    foot: Math.max(own.bottom, wrapper.bottom),
  };
}

/** The same with every row, and every cell of the first one, to draw the bars and previews. */
function visibleTable(table: HTMLTableElement) {
  return {
    ...visibleFrame(table),
    rows: Array.from(table.rows, (row) => row.getBoundingClientRect()),
    cells: Array.from(table.rows[0]?.cells ?? [], (cell) => cell.getBoundingClientRect()),
  };
}

type Hover = { table: HTMLTableElement; axes: readonly Axis[] };

/**
 * The table whose last row or column, or the margin past it, is under the pointer. Only the table
 * the pointer is at has its last row and column measured.
 */
function hoverAt(editor: Editor, x: number, y: number): Hover | null {
  for (const table of editor.view.dom.querySelectorAll("table")) {
    const box = visibleFrame(table);
    // Tables follow each other down the page: none after this one can be higher.
    if (y < box.top) break;
    if (y > box.foot + REACH || x < box.left || x > box.right + REACH) continue;
    const firstRow = table.rows[0];
    const lastRow = table.rows[table.rows.length - 1]?.getBoundingClientRect();
    const lastCell = firstRow?.cells[firstRow.cells.length - 1]?.getBoundingClientRect();
    if (!lastRow || !lastCell) continue;
    const axes: Axis[] = [];
    if (y >= lastRow.top) axes.push("row");
    if (x >= Math.min(lastCell.left, box.right - REACH)) axes.push("column");
    if (axes.length > 0) return { table, axes };
  }
  return null;
}

/** The position and node of the table drawn by `element`. */
function tableOf(editor: Editor, element: HTMLTableElement) {
  const cell = element.querySelector("th, td");
  if (cell === null || !editor.view.dom.contains(cell)) return null;
  const $pos = editor.state.doc.resolve(editor.view.posAtDOM(cell, 0));
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node: ProseMirrorNode = $pos.node(depth);
    if (node.type.spec.tableRole === "table") return { pos: $pos.before(depth), node };
  }
  return null;
}

/** The table element that holds the caret. */
function selectedTable(editor: Editor): HTMLTableElement | null {
  const cell = selectionCell(editor.state);
  if (cell === null) return null;
  const dom = editor.view.nodeDOM(cell.pos);
  if (!(dom instanceof HTMLElement)) return null;
  return dom instanceof HTMLTableElement ? dom : dom.querySelector("table");
}

/** What is drawn: the table, which bars, and its edges relative to the overlay. */
type Layout = {
  table: HTMLTableElement;
  axes: readonly Axis[];
  box: Box & { foot: number };
  /** Where the column bar starts: the visible right edge, kept inside the window. */
  columnLeft: number;
  rowTops: number[];
  columnLefts: number[];
  rowStep: number;
  columnStep: number;
};

const signature = (layout: Layout) => JSON.stringify({ ...layout, table: undefined });

const sameLayout = (a: Layout | null, b: Layout | null): boolean =>
  a === null || b === null ? a === b : a.table === b.table && signature(a) === signature(b);

type Preview = { axis: Axis; delta: number };

type Drag = {
  axis: Axis;
  table: HTMLTableElement;
  pos: number;
  doc: ProseMirrorNode;
  x: number;
  y: number;
  step: number;
  removable: number;
  moved: boolean;
  delta: number;
};

export type TableControlsProps = { editor: Editor | null; labels?: TableControlsLabels };

export function TableControls({
  editor,
  labels = DEFAULT_TABLE_CONTROLS_LABELS,
}: TableControlsProps) {
  // `setEditable` makes no transaction, only `update`. Typing does too, and changes nothing here.
  const subscribe = useCallback(
    (changed: () => void) => {
      editor?.on("update", changed);
      return () => {
        editor?.off("update", changed);
      };
    },
    [editor],
  );
  const editable = useSyncExternalStore(subscribe, () => editor?.isEditable ?? false);
  if (editor === null || !editable) return null;
  return <EdgeControls editor={editor} labels={labels} />;
}

function EdgeControls({ editor, labels }: { editor: Editor; labels: TableControlsLabels }) {
  const anchorRef = useRef<HTMLDivElement>(null);
  /** The writer is working in the editor, so the caret's table keeps its bars. */
  const engaged = useRef(editor.isFocused);
  const hover = useRef<Hover | null>(null);
  const drag = useRef<Drag | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  /** The click that ends a drag must not add a row. A new press or key is a new gesture. */
  const suppressClick = useRef(false);
  const shown = useRef<Layout | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [announcement, setAnnouncement] = useState({ id: 0, text: "" });
  const say = useCallback((text: string) => {
    setAnnouncement((previous) => ({ id: previous.id + 1, text }));
  }, []);

  function measure(): Layout | null {
    const anchor = anchorRef.current;
    if (anchor === null || editor.isDestroyed) return null;
    const held = drag.current;
    let active: Hover | null;
    if (held !== null) {
      active = { table: held.table, axes: [held.axis] };
    } else {
      const selected = engaged.current ? selectedTable(editor) : null;
      const hovered = hover.current?.table.isConnected ? hover.current : null;
      if (hovered !== null && hovered.table !== selected) active = hovered;
      else active = selected === null ? null : { table: selected, axes: BOTH };
    }
    if (active === null || !active.table.isConnected) return null;
    const found = tableOf(editor, active.table);
    if (found === null || !isGridTable(found.node)) return null;
    const origin = anchor.getBoundingClientRect();
    const box = visibleTable(active.table);
    const x = (value: number) => Math.round(value - origin.left);
    const y = (value: number) => Math.round(value - origin.top);
    const lastRow = box.rows[box.rows.length - 1];
    const lastCell = box.cells[box.cells.length - 1];
    return {
      table: active.table,
      axes: active.axes,
      box: {
        left: x(box.left),
        top: y(box.top),
        right: x(box.right),
        bottom: y(box.bottom),
        foot: y(box.foot),
      },
      columnLeft: x(Math.min(box.right, window.innerWidth - barWidth())),
      rowTops: box.rows.map((row) => y(row.top)),
      columnLefts: box.cells.map((cell) => x(cell.left)),
      rowStep: Math.round(Math.max(lastRow?.height ?? 0, MIN_ROW_STEP)),
      columnStep: Math.round(Math.max(lastCell?.width ?? 0, MIN_COLUMN_STEP)),
    };
  }

  // Renders only when what is drawn changes: this runs on every keystroke and scroll.
  function sync(): void {
    const next = measure();
    if (sameLayout(shown.current, next)) return;
    shown.current = next;
    setLayout(next);
  }
  // `sync` reads only refs and the editor, but it is remade each render: listeners call the last one.
  const latestSync = useRef(sync);
  const refresh = useCallback(() => latestSync.current(), []);
  useLayoutEffect(() => {
    latestSync.current = sync;
    sync();
  });

  const cancelDrag = useCallback(() => {
    if (drag.current === null) return;
    stopDrag.current?.();
    // The button may still be held: the click its release makes must not add a row.
    suppressClick.current = true;
    refresh();
  }, [refresh]);

  useEffect(() => {
    const dom = editor.view.dom;
    const onTransaction = () => {
      if (drag.current !== null && editor.state.doc !== drag.current.doc) cancelDrag();
      refresh();
    };
    const onFocus = () => {
      engaged.current = true;
      refresh();
    };
    // Working anywhere outside the editor's frame puts the caret's bars away.
    const onOutside = (event: Event) => {
      const frame = anchorRef.current?.parentElement;
      if (!frame || frame.contains(event.target as Node)) return;
      if (!engaged.current && hover.current === null) return;
      engaged.current = false;
      hover.current = null;
      refresh();
    };
    // One look under the pointer per frame, at where it was last.
    let pointer: { x: number; y: number } | null = null;
    let frame: number | null = null;
    const lookUnderPointer = () => {
      frame = null;
      if (pointer === null || drag.current !== null || editor.isDestroyed) return;
      const next = hoverAt(editor, pointer.x, pointer.y);
      const previous = hover.current;
      if (previous?.table === next?.table && previous?.axes.join() === next?.axes.join()) {
        return;
      }
      hover.current = next;
      refresh();
    };
    const onMouseMove = (event: MouseEvent) => {
      const onControls = anchorRef.current?.contains(event.target as Node) === true;
      pointer = onControls ? null : { x: event.clientX, y: event.clientY };
      if (pointer !== null && frame === null) frame = requestAnimationFrame(lookUnderPointer);
    };
    editor.on("transaction", onTransaction);
    editor.on("focus", onFocus);
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("focusin", onOutside, true);
    document.addEventListener("mousemove", onMouseMove);
    window.addEventListener("resize", refresh);
    // Capture: a table's wrapper scrolls, and `scroll` does not bubble.
    dom.addEventListener("scroll", refresh, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refresh);
    observer?.observe(dom);
    return () => {
      editor.off("transaction", onTransaction);
      editor.off("focus", onFocus);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("focusin", onOutside, true);
      document.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("resize", refresh);
      dom.removeEventListener("scroll", refresh, true);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      stopDrag.current?.();
    };
  }, [editor, refresh, cancelDrag]);

  function apply(axis: Axis, pos: number, delta: number): void {
    const kind = axis === "row" ? "resizeRows" : "resizeColumns";
    const result = editTable(editor, pos, { kind, delta });
    if (!result.ok) say(labels.refused);
    else say(delta > 0 ? labels.added(axis, delta) : labels.removed(axis, -delta));
  }

  const onClick = (axis: Axis) => {
    if (suppressClick.current || layout === null) return;
    const found = tableOf(editor, layout.table);
    if (found !== null) apply(axis, found.pos, 1);
  };

  const onMouseDown = (axis: Axis, event: ReactMouseEvent) => {
    if (event.button !== 0 || drag.current !== null || layout === null) return;
    suppressClick.current = false;
    // Keeps the caret and the focus where they are.
    event.preventDefault();
    const found = tableOf(editor, layout.table);
    if (found === null) return;
    const held: Drag = {
      axis,
      table: layout.table,
      pos: found.pos,
      doc: editor.state.doc,
      x: event.clientX,
      y: event.clientY,
      step: axis === "row" ? layout.rowStep : layout.columnStep,
      removable: axis === "row" ? removableRows(found.node) : removableColumns(found.node),
      moved: false,
      delta: 0,
    };
    drag.current = held;

    const onMove = (moved: MouseEvent) => {
      // The release never arrived: nothing is held, so nothing is being dragged.
      if ((moved.buttons & 1) === 0) {
        cancelDrag();
        return;
      }
      const dx = moved.clientX - held.x;
      const dy = moved.clientY - held.y;
      if (!held.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      held.moved = true;
      if (editor.state.doc !== held.doc || !editor.isEditable) {
        cancelDrag();
        return;
      }
      const steps = Math.round((held.axis === "row" ? dy : dx) / held.step);
      held.delta = Math.min(Math.max(steps, -held.removable), MOST_ADDED) || 0;
      setPreview({ axis: held.axis, delta: held.delta });
    };
    const onUp = () => {
      stop();
      if (!held.moved) return;
      suppressClick.current = true;
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (held.delta !== 0 && editor.state.doc === held.doc) {
        apply(held.axis, held.pos, held.delta);
      }
      refresh();
    };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      cancelDrag();
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", cancelDrag);
      window.removeEventListener("contextmenu", cancelDrag);
      stopDrag.current = null;
      drag.current = null;
      setPreview(null);
    };
    stopDrag.current = stop;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", cancelDrag);
    window.addEventListener("contextmenu", cancelDrag);
  };

  const bar = (axis: Axis, at: Layout) => (
    <button
      type="button"
      data-table-bar={axis}
      aria-label={axis === "row" ? labels.addRow : labels.addColumn}
      title={axis === "row" ? labels.addRow : labels.addColumn}
      onMouseDown={(event) => onMouseDown(axis, event)}
      onClick={() => onClick(axis)}
      onKeyDown={() => {
        suppressClick.current = false;
      }}
      style={
        axis === "row"
          ? { left: at.box.left, top: at.box.foot, width: at.box.right - at.box.left }
          : { left: at.columnLeft, top: at.box.top, height: at.box.bottom - at.box.top }
      }
      {...stylex.props(styles.bar, axis === "row" ? styles.rowBar : styles.columnBar)}
    >
      <Plus size={12} aria-hidden="true" />
    </button>
  );

  return (
    <div ref={anchorRef} data-table-controls="" {...stylex.props(styles.anchor)}>
      {layout?.axes.includes("row") ? bar("row", layout) : null}
      {layout?.axes.includes("column") ? bar("column", layout) : null}
      {layout !== null && preview !== null && preview.delta !== 0 ? (
        <DragPreview layout={layout} preview={preview} label={labels.preview} />
      ) : null}
      {/* No `status` role: the editor's own notices are the page's status region. */}
      <div aria-live="polite" data-table-announcer="" {...stylex.props(styles.hidden)}>
        <span key={announcement.id}>{announcement.text}</span>
      </div>
    </div>
  );
}

/** What releasing the drag would do: ghost strips to be added, or a tint over what goes. */
function DragPreview({
  layout,
  preview: { axis, delta },
  label,
}: {
  layout: Layout;
  preview: Preview;
  label: TableControlsLabels["preview"];
}) {
  const { box, rowStep, columnStep } = layout;
  const row = axis === "row";
  const step = row ? rowStep : columnStep;
  const starts = row ? layout.rowTops : layout.columnLefts;
  const strips =
    delta > 0
      ? Array.from({ length: delta }, (_, i) =>
          row
            ? {
                left: box.left,
                top: box.bottom + i * step,
                width: box.right - box.left,
                height: step,
              }
            : {
                left: box.right + i * step,
                top: box.top,
                width: step,
                height: box.bottom - box.top,
              },
        )
      : [];
  const from = starts[starts.length + delta] ?? 0;
  const removed =
    delta < 0
      ? row
        ? { left: box.left, top: from, width: box.right - box.left, height: box.bottom - from }
        : {
            left: Math.max(from, box.left),
            top: box.top,
            width: box.right - Math.max(from, box.left),
            height: box.bottom - box.top,
          }
      : null;
  const badge = row
    ? { left: box.left, top: box.bottom + Math.max(delta, 0) * step + BAR + 2 }
    : { left: box.right + BAR + 4, top: box.top };
  return (
    <div data-table-preview="" aria-hidden="true">
      {strips.map((style, i) => (
        <div key={i} data-table-ghost="" style={style} {...stylex.props(styles.ghost)} />
      ))}
      {removed === null ? null : (
        <div data-table-removal="" style={removed} {...stylex.props(styles.removal)} />
      )}
      <div style={badge} {...stylex.props(styles.badge)}>
        {label(axis, delta)}
      </div>
    </div>
  );
}

const styles = stylex.create({
  anchor: {
    height: 0,
    left: 0,
    position: "absolute",
    top: 0,
    width: 0,
    zIndex: layers.raised,
  },
  bar: {
    alignItems: "center",
    // The gap to the table is part of the button, so the pointer never crosses dead space.
    backgroundClip: "content-box",
    backgroundColor: { default: v5.chip, ":hover": v5.hov, ":focus-visible": v5.hov },
    borderRadius: radii.chip,
    borderWidth: 0,
    boxSizing: "border-box",
    color: { default: v5.ink3, ":hover": v5.ink, ":focus-visible": v5.ink },
    cursor: "pointer",
    display: "flex",
    justifyContent: "center",
    outlineColor: v5Accent.acc,
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    padding: 0,
    position: "absolute",
    userSelect: "none",
  },
  rowBar: {
    height: { default: "18px", "@media (pointer: coarse)": "28px" },
    paddingTop: "3px",
  },
  columnBar: {
    paddingLeft: "3px",
    width: { default: "18px", "@media (pointer: coarse)": "28px" },
  },
  ghost: {
    backgroundColor: v5Accent.accSoft,
    borderColor: v5Accent.acc,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    pointerEvents: "none",
    position: "absolute",
  },
  removal: {
    backgroundColor: `color-mix(in srgb, ${v5.danger} 22%, transparent)`,
    borderColor: v5.danger,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    pointerEvents: "none",
    position: "absolute",
  },
  badge: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink,
    fontSize: typeScale.small,
    padding: "2px 6px",
    pointerEvents: "none",
    position: "absolute",
    whiteSpace: "nowrap",
    zIndex: 1,
  },
  hidden: {
    border: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
});
