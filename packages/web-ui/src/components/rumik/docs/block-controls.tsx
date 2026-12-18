/**
 * Block controls for the Docs editor (Layer 5): a `+` and a six-dot handle hanging in the margin
 * before the block the pointer or the caret is on (the text keeps the column's own left edge). The handle drags the block (drop line,
 * auto-scroll near the edges, Escape cancels) and opens a keyboard menu with Move up, Move down,
 * Duplicate and Delete. Reusable: it takes any Tiptap editor and any `BlockMovePlanner`.
 *
 *   <BlockControls editor={editor} planner={planner}>
 *     <EditorContent editor={editor} />
 *   </BlockControls>
 *
 * Safety rules, all enforced here and in `block-move-port.ts`:
 * - Moves exist only while the planner says so. With no planner, a planner that throws or one
 *   that refuses, Move up/down are disabled with the reason and dragging does not start.
 *   Duplicate, Delete and `+` are ordinary edits and stay.
 * - The planner is asked again at every action and on every pointer step of a drag; a drag whose
 *   document changed (a remote or merged edit) or whose planner turned off is cancelled, never
 *   guessed.
 * - A read-only editor shows no controls at all.
 * - Touch has no drag: tapping the handle opens the menu.
 * - Every result is announced in a polite live region.
 */
import * as stylex from "@stylexjs/stylex";
import type { Editor } from "@tiptap/react";
import { GripVertical, Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { deleteBlock, duplicateBlock, insertBlockBelow } from "./block-actions";
import {
  autoScrollDelta,
  blockIndexAtY,
  DEFAULT_BLOCK_CONTROLS_LABELS,
  describeBlock,
  dropTargetAt,
  type BlockControlsLabels,
  type BlockRect,
  type DropTarget,
} from "./block-controls-model";
import {
  BLOCK_MOVE_UNDO_REFUSED_EVENT,
  moveBlock,
  type BlockMoveGate,
  type BlockMovePlanner,
} from "./block-move-port";
import { computePopupPlacement, type PopupPlacement } from "./editor-popup-position";

const ROW_HEIGHT = 24;
const DRAG_THRESHOLD_PX = 4;
const SCROLL_TICK_MS = 16;
/** Space kept between the handle and the text, for the focus cue and a pointer's way to the row. */
const TEXT_CLEARANCE_PX = 16;

const styles = stylex.create({
  frame: { boxSizing: "border-box", position: "relative" },
  overlay: {
    insetBlockStart: 0,
    insetInlineEnd: 0,
    insetInlineStart: 0,
    pointerEvents: "none",
    position: "absolute",
    zIndex: 2,
  },
  row: {
    alignItems: "center",
    display: "flex",
    gap: "2px",
    height: `${ROW_HEIGHT}px`,
    justifyContent: "flex-end",
    pointerEvents: "auto",
    position: "absolute",
    insetInlineStart: 0,
    boxSizing: "border-box",
    paddingInlineEnd: `${TEXT_CLEARANCE_PX}px`,
  },
  button: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov, ":focus-visible": v5.hov },
    borderRadius: "5px",
    borderWidth: 0,
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    height: "24px",
    justifyContent: "center",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    padding: 0,
    width: "24px",
  },
  grab: { cursor: "grab" },
  dragging: { cursor: "grabbing" },
  line: {
    backgroundColor: v5Accent.acc,
    borderRadius: "1px",
    height: "2px",
    insetInlineEnd: 0,
    pointerEvents: "none",
    position: "absolute",
  },
  menu: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
    padding: "4px",
    position: "fixed",
    width: "min(220px, calc(100vw - 16px))",
    zIndex: 50,
  },
  item: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov, ":focus": v5.hov },
    borderRadius: "6px",
    borderWidth: 0,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13px",
    minHeight: "32px",
    outline: "none",
    padding: "4px 8px",
    textAlign: "start",
    width: "100%",
  },
  itemDisabled: { color: v5.ink3, cursor: "not-allowed" },
  itemDanger: { color: v5.danger },
  note: { color: v5.ink3, fontSize: "11.5px", margin: 0, padding: "6px 8px 4px" },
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

export type BlockControlsProps = {
  editor: Editor | null;
  /** `null` while none exists: the move items and dragging stay off, with the reason given. */
  planner: BlockMovePlanner | null;
  labels?: Partial<BlockControlsLabels>;
  /** Typed into the new block by `+`, so the command menu opens. `null` for a host with no menu. */
  commandTrigger?: string | null;
  /**
   * The margin the controls hang in, in px. The frame reaches this far before the text (a negative
   * start margin cancels its own padding), so the text stays on the column's left edge and the
   * pointer still finds the controls over the whole margin. The host keeps this much free before
   * the column: an ancestor that scrolls or clips would cut the controls off.
   */
  gutter?: number;
  children: ReactNode;
};

type MenuState = { index: number; returnTo: "handle" | "editor" };
type DragView = { source: number; target: DropTarget | null };
type DragRuntime = {
  source: number;
  doc: unknown;
  target: DropTarget | null;
  lastY: number;
  announcedTo: number | null;
};

const safeGate = (planner: BlockMovePlanner | null): BlockMoveGate => {
  if (planner === null) return { enabled: false, reason: "unproven" };
  try {
    return planner.availability();
  } catch {
    return { enabled: false, reason: "unproven" };
  }
};

function measureBlocks(editor: Editor): BlockRect[] {
  const rects: BlockRect[] = [];
  let pos = 0;
  const { doc } = editor.state;
  for (let i = 0; i < doc.childCount; i += 1) {
    const dom = editor.view.nodeDOM(pos);
    const box = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
    const previous = rects[i - 1];
    rects.push(
      box === null
        ? { top: previous?.bottom ?? 0, bottom: previous?.bottom ?? 0 }
        : { top: box.top, bottom: box.bottom },
    );
    pos += doc.child(i).nodeSize;
  }
  return rects;
}

/** The top of one top-level block, read from its own DOM node alone (no layout read of the others). */
function blockTop(editor: Editor, index: number): number | null {
  const { doc } = editor.state;
  if (index < 0 || index >= doc.childCount) return null;
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  const dom = editor.view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom.getBoundingClientRect().top : null;
}

function scrollParentOf(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement ?? null; node !== null; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

export function BlockControls({
  editor,
  planner,
  labels,
  commandTrigger = "/",
  gutter = 68,
  children,
}: BlockControlsProps) {
  const text = useMemo<BlockControlsLabels>(
    () => ({
      ...DEFAULT_BLOCK_CONTROLS_LABELS,
      ...labels,
      blockNames: { ...DEFAULT_BLOCK_CONTROLS_LABELS.blockNames, ...labels?.blockNames },
    }),
    [labels],
  );
  const frameRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [, bump] = useReducer((value: number) => value + 1, 0);
  const [hover, setHover] = useState<number | null>(null);
  const [focusWithin, setFocusWithin] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [drag, setDrag] = useState<DragView | null>(null);
  const [announcement, setAnnouncement] = useState<{ id: number; text: string }>({
    id: 0,
    text: "",
  });
  const [rowTop, setRowTop] = useState(0);
  const [placement, setPlacement] = useState<PopupPlacement | null>(null);
  const runtime = useRef<DragRuntime | null>(null);
  const press = useRef<{ x: number; y: number; index: number } | null>(null);
  const suppressClick = useRef(false);
  const stopDrag = useRef<(() => void) | null>(null);
  /** True while the menu itself edits the document, so its own move does not close it. */
  const ownEdit = useRef(false);
  const live = useRef({ editor, planner, text });
  live.current = { editor, planner, text };
  const menuId = useId();
  const handleId = useId();
  const noteId = useId();

  const say = useCallback(
    (message: string) => setAnnouncement((prev) => ({ id: prev.id + 1, text: message })),
    [],
  );

  // Re-render on every document or selection change, so the active block and the gate stay true.
  // If a drag is active and the document changed underneath it, cancel immediately.
  useEffect(() => {
    if (editor === null) return;
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      bump();
      // An open menu holds a block index: once the document changes under it (another writer
      // inserted or removed a block), that index names a different block, so Delete or Duplicate
      // would hit a neighbour. Close it instead of acting on a stale index.
      if (transaction.docChanged && !ownEdit.current) setMenu(null);
      const current = runtime.current;
      if (current !== null && editor.state.doc !== current.doc) {
        stopDrag.current?.();
        stopDrag.current = null;
        runtime.current = null;
        press.current = null;
        setDrag(null);
        say(live.current.text.refused("stale-intent"));
      }
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, say]);

  const editable = editor !== null && editor.isEditable;
  const count = editor?.state.doc.childCount ?? 0;
  const caret = editor !== null && focusWithin ? editor.state.selection.$from.index(0) : null;
  const rawActive = drag?.source ?? menu?.index ?? hover ?? caret;
  const active = editable && rawActive !== null && rawActive < count ? rawActive : null;
  const gate = safeGate(planner);

  // If the solo gate closes while a drag is held (e.g. a second writer joins or connection drops),
  // cancel the drag right away instead of waiting for pointer movement.
  const gateReason = gate.enabled ? null : gate.reason;
  useEffect(() => {
    if (gateReason === null || runtime.current === null) return;
    stopDrag.current?.();
    stopDrag.current = null;
    runtime.current = null;
    press.current = null;
    setDrag(null);
    say(live.current.text.refused(gateReason));
  }, [gateReason, say]);

  // Where the row sits: the top of the active block, relative to the frame.
  useLayoutEffect(() => {
    if (editor === null || active === null || frameRef.current === null) return;
    const blockTopY = blockTop(editor, active);
    if (blockTopY === null) return;
    const top = Math.round(blockTopY - frameRef.current.getBoundingClientRect().top);
    setRowTop((previous) => (previous === top ? previous : top));
  });

  // The menu: placed beside its handle, kept on screen.
  useLayoutEffect(() => {
    const element = menuRef.current;
    const anchor = handleRef.current;
    if (menu === null || element === null || anchor === null) {
      setPlacement(null);
      return;
    }
    const box = anchor.getBoundingClientRect();
    const size = element.getBoundingClientRect();
    setPlacement(
      computePopupPlacement(
        { left: box.left, top: box.top, bottom: box.bottom },
        { width: size.width, height: Math.max(element.scrollHeight + 2, size.height) },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [menu, rowTop, gate.enabled]);

  const focusItem = useCallback((index: number) => itemRefs.current[index]?.focus(), []);
  const menuOpen = menu !== null;
  const menuFocus = useRef(false);
  // Focus waits for the menu to be placed: a hidden element cannot take focus.
  useEffect(() => {
    if (menuOpen && placement !== null && menuFocus.current) {
      menuFocus.current = false;
      const first = itemRefs.current.findIndex(
        (item) => item?.getAttribute("aria-disabled") !== "true",
      );
      focusItem(Math.max(0, first));
    }
  }, [menuOpen, placement, focusItem]);

  // A pointer outside the menu closes it.
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target !== null &&
        (menuRef.current?.contains(target) || handleRef.current?.contains(target))
      ) {
        return;
      }
      setMenu(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  // Block actions of the menu and of the shortcuts.
  const describeAt = (index: number) => {
    const current = live.current.editor;
    return current === null || index >= current.state.doc.childCount
      ? ""
      : describeBlock(current.state.doc.child(index), live.current.text);
  };

  const runMove = useCallback(
    (index: number, to: number): number | null => {
      const { editor: current, planner: currentPlanner, text: words } = live.current;
      if (current === null) return null;
      const outcome = moveBlock(current, currentPlanner, index, to);
      if (outcome.status === "refused") {
        say(words.refused(outcome.reason));
        return null;
      }
      const { doc } = current.state;
      say(words.moved(describeBlock(doc.child(outcome.to), words), outcome.to + 1, doc.childCount));
      return outcome.to;
    },
    [say],
  );

  const moveBy = (index: number, delta: -1 | 1) => {
    ownEdit.current = true;
    let to: number | null;
    try {
      to = runMove(index, index + delta);
    } finally {
      ownEdit.current = false;
    }
    if (to !== null)
      setMenu((previous) => (previous === null ? previous : { ...previous, index: to }));
  };

  const duplicate = (index: number) => {
    if (editor === null) return;
    const result = duplicateBlock(editor, index);
    setMenu(null);
    if (result.ok) {
      say(text.duplicated(describeAt(result.index), result.index + 1, editor.state.doc.childCount));
      editor.view.focus();
    }
  };

  const remove = (index: number) => {
    if (editor === null) return;
    const name = describeAt(index);
    const result = deleteBlock(editor, index);
    setMenu(null);
    if (result.ok) {
      say(text.deleted(name));
      editor.view.focus();
    }
  };

  const add = (index: number) => {
    if (editor === null) return;
    const result = insertBlockBelow(editor, index, { trigger: commandTrigger });
    setMenu(null);
    if (result.ok) say(text.added());
  };

  // Shortcuts from the editor: Alt+Shift+Up/Down move the caret's block, Alt+Shift+M opens its menu.
  useEffect(() => {
    if (editor === null) return;
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
      if (!editor.isEditable) return;
      const index = editor.state.selection.$from.index(0);
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const to = index + (event.key === "ArrowUp" ? -1 : 1);
        if (to < 0 || to >= editor.state.doc.childCount) return;
        runMove(index, to);
      } else if (event.code === "KeyM") {
        event.preventDefault();
        menuFocus.current = true;
        setMenu({ index, returnTo: "editor" });
      }
    };
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [editor, runMove]);

  // The undo guard refused an undo or redo of a move: say why.
  useEffect(() => {
    if (editor === null) return;
    const dom = editor.view.dom;
    const onRefused = (event: Event) => {
      const kind = (event as CustomEvent<{ kind: "undo" | "redo" }>).detail.kind;
      say(live.current.text.undoRefused(kind));
    };
    dom.addEventListener(BLOCK_MOVE_UNDO_REFUSED_EVENT, onRefused);
    return () => dom.removeEventListener(BLOCK_MOVE_UNDO_REFUSED_EVENT, onRefused);
  }, [editor, say]);

  // --- Drag -----------------------------------------------------------------------------------

  const endDrag = useCallback(() => {
    stopDrag.current?.();
    stopDrag.current = null;
    runtime.current = null;
    press.current = null;
    setDrag(null);
  }, []);

  const cancelDrag = useCallback(
    (reason?: string) => {
      const current = runtime.current;
      const { text: words } = live.current;
      const name =
        current === null ? "" : describeAtLive(live.current.editor, current.source, words);
      endDrag();
      say(reason === undefined ? words.dragCancelled(name) : words.refused(reason));
    },
    [endDrag, say],
  );

  const updateDrag = useCallback(
    (clientY: number) => {
      const current = runtime.current;
      const { editor: ed, planner: pl, text: words } = live.current;
      if (current === null || ed === null) return;
      current.lastY = clientY;
      if (ed.state.doc !== current.doc) return cancelDrag("stale-intent");
      const allowed = safeGate(pl);
      if (!allowed.enabled) return cancelDrag(allowed.reason);
      const target = dropTargetAt(measureBlocks(ed), clientY, current.source);
      current.target = target;
      setDrag({ source: current.source, target });
      const to = target?.to ?? null;
      if (to !== current.announcedTo) {
        current.announcedTo = to;
        if (to !== null) {
          say(
            words.dragOver(
              describeAtLive(ed, current.source, words),
              to + 1,
              ed.state.doc.childCount,
            ),
          );
        }
      }
    },
    [cancelDrag, say],
  );

  const beginDrag = useCallback(
    (index: number, clientY: number) => {
      const { editor: ed, planner: pl, text: words } = live.current;
      if (ed === null) return;
      const allowed = safeGate(pl);
      if (!allowed.enabled) {
        press.current = null;
        say(words.refused(allowed.reason));
        return;
      }
      setMenu(null);
      runtime.current = {
        source: index,
        doc: ed.state.doc,
        target: null,
        lastY: clientY,
        announcedTo: null,
      };
      say(words.dragStarted(describeAtLive(ed, index, words)));
      const sourceDom = ed.view.nodeDOM(
        Array.from({ length: index }).reduce<number>(
          (pos, _, i) => pos + ed.state.doc.child(i).nodeSize,
          0,
        ),
      );
      const dimmed = sourceDom instanceof HTMLElement ? sourceDom : null;
      const previousOpacity = dimmed?.style.opacity ?? "";
      if (dimmed !== null) dimmed.style.opacity = "0.45";

      const scroller = scrollParentOf(frameRef.current);
      const timer = window.setInterval(() => {
        const state = runtime.current;
        if (state === null) return;
        const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
        const delta = autoScrollDelta(state.lastY, view);
        if (delta === 0) return;
        if (scroller === null) window.scrollBy(0, delta);
        else scroller.scrollTop += delta;
        updateDrag(state.lastY);
      }, SCROLL_TICK_MS);
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancelDrag();
      };
      const onBlur = () => cancelDrag();
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", onBlur);
      stopDrag.current = () => {
        window.clearInterval(timer);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", onBlur);
        if (dimmed !== null) dimmed.style.opacity = previousOpacity;
      };
      updateDrag(clientY);
    },
    [cancelDrag, say, updateDrag],
  );

  const drop = useCallback(() => {
    const current = runtime.current;
    const { editor: ed, planner: pl, text: words } = live.current;
    if (current === null || ed === null) return;
    const target = current.target;
    const staleDoc = ed.state.doc !== current.doc;
    endDrag();
    if (staleDoc) return say(words.refused("stale-intent"));
    if (target === null) return say(words.dragCancelled(describeAtLive(ed, current.source, words)));
    const outcome = moveBlock(ed, pl, current.source, target.to);
    if (outcome.status === "refused") return say(words.refused(outcome.reason));
    const { doc } = ed.state;
    say(words.moved(describeBlock(doc.child(outcome.to), words), outcome.to + 1, doc.childCount));
    ed.view.focus();
  }, [endDrag, say]);

  const onHandleMouseDown = (event: React.MouseEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0) return;
    press.current = { x: event.clientX, y: event.clientY, index };
    const move = (e: MouseEvent) => {
      if (runtime.current !== null) return updateDrag(e.clientY);
      const start = press.current;
      if (start === null) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      suppressClick.current = true;
      beginDrag(start.index, e.clientY);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (runtime.current !== null) {
        drop();
      } else {
        press.current = null;
      }
      // The click that follows a drag must not open the menu.
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  useEffect(() => () => stopDrag.current?.(), []);

  // --- Pointer over the frame -----------------------------------------------------------------

  const onFrameMouseMove = (event: React.MouseEvent) => {
    if (editor === null || menu !== null || runtime.current !== null) return;
    if (!editor.isEditable) return;
    const index = blockIndexAtY(measureBlocks(editor), event.clientY);
    setHover((previous) => (previous === index ? previous : index));
  };
  const onFrameMouseLeave = () => {
    if (menu === null && runtime.current === null) setHover(null);
  };

  // --- Menu -----------------------------------------------------------------------------------

  const activeIsHeading =
    active !== null &&
    editor !== null &&
    active < count &&
    editor.state.doc.child(active).type.name === "heading";
  const menuIsHeading =
    menu !== null &&
    editor !== null &&
    menu.index < count &&
    editor.state.doc.child(menu.index).type.name === "heading";
  const handleTitle = activeIsHeading ? `${text.handle}. ${text.headingMovesAlone}` : text.handle;
  const items = [
    {
      id: "up",
      label: text.moveUp,
      disabled: !gate.enabled || (menu?.index ?? 0) <= 0,
      move: true,
    },
    {
      id: "down",
      label: text.moveDown,
      disabled: !gate.enabled || (menu?.index ?? 0) >= count - 1,
      move: true,
    },
    { id: "duplicate", label: text.duplicate, disabled: false, move: false },
    { id: "delete", label: text.delete, disabled: false, move: false },
  ] as const;

  const closeMenu = (restore: boolean) => {
    const target = menu?.returnTo;
    setMenu(null);
    if (!restore) return;
    if (target === "editor") editor?.view.focus();
    else handleRef.current?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const focused = itemRefs.current.findIndex((item) => item === document.activeElement);
    const last = items.length - 1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(focused >= last ? 0 : focused + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(focused <= 0 ? last : focused - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(last);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    } else if (event.key === "Tab") {
      closeMenu(false);
    }
  };

  const activate = (id: (typeof items)[number]["id"], disabled: boolean) => {
    if (menu === null) return;
    if (disabled) {
      if (!gate.enabled && (id === "up" || id === "down")) say(text.unavailable(gate.reason));
      return;
    }
    if (id === "up") moveBy(menu.index, -1);
    else if (id === "down") moveBy(menu.index, 1);
    else if (id === "duplicate") duplicate(menu.index);
    else remove(menu.index);
  };

  const toggleMenu = (index: number, focus: boolean) => {
    if (suppressClick.current) return;
    menuFocus.current = focus;
    setMenu((previous) => (previous === null ? { index, returnTo: "handle" } : null));
  };

  const frameStyle = {
    marginInlineStart: `${-gutter}px`,
    paddingInlineStart: `${gutter}px`,
  };
  const lineTop =
    drag?.target !== null && drag !== null && frameRef.current !== null
      ? Math.round(drag.target.lineY - frameRef.current.getBoundingClientRect().top)
      : null;

  return (
    <div
      ref={frameRef}
      data-block-controls-frame=""
      style={frameStyle}
      onMouseMove={onFrameMouseMove}
      onMouseLeave={onFrameMouseLeave}
      onFocusCapture={() => setFocusWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusWithin(false);
      }}
      {...stylex.props(styles.frame)}
    >
      {children}
      {editor !== null && editable ? (
        <div data-block-controls="" {...stylex.props(styles.overlay)}>
          {active !== null ? (
            <div
              data-block-row={active}
              style={{ top: rowTop, width: gutter }}
              {...stylex.props(styles.row)}
            >
              <button
                type="button"
                data-block-add=""
                aria-label={text.add}
                title={text.add}
                onClick={() => add(active)}
                {...stylex.props(styles.button)}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
              <button
                ref={handleRef}
                id={handleId}
                type="button"
                data-block-handle=""
                aria-label={text.handle}
                title={handleTitle}
                aria-haspopup="menu"
                aria-expanded={menu !== null}
                aria-controls={menu !== null ? menuId : undefined}
                onMouseDown={(event) => onHandleMouseDown(event, active)}
                onClick={() => toggleMenu(active, true)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && menu === null) {
                    event.preventDefault();
                    toggleMenu(active, true);
                  }
                }}
                {...stylex.props(styles.button, drag === null ? styles.grab : styles.dragging)}
              >
                <GripVertical size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {lineTop !== null ? (
            <div
              data-block-drop-line=""
              role="presentation"
              style={{ top: lineTop - 1, insetInlineStart: gutter }}
              {...stylex.props(styles.line)}
            />
          ) : null}
        </div>
      ) : null}
      {menu !== null && editable ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-labelledby={handleId}
          aria-orientation="vertical"
          data-block-menu=""
          onKeyDown={onMenuKeyDown}
          style={{
            left: placement?.left ?? 0,
            top: placement?.top ?? 0,
            maxHeight: placement?.maxHeight,
            visibility: placement ? "visible" : "hidden",
          }}
          {...stylex.props(styles.menu)}
        >
          {items.map((item, index) => (
            <button
              key={item.id}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitem"
              data-block-menu-item={item.id}
              aria-disabled={item.disabled ? "true" : undefined}
              aria-describedby={item.disabled && item.move && !gate.enabled ? noteId : undefined}
              onClick={() => activate(item.id, item.disabled)}
              {...stylex.props(
                styles.item,
                item.disabled && styles.itemDisabled,
                item.id === "delete" && styles.itemDanger,
              )}
            >
              {item.label}
            </button>
          ))}
          {menuIsHeading ? (
            <p role="note" data-block-heading-note="" {...stylex.props(styles.note)}>
              {text.headingMovesAlone}
            </p>
          ) : null}
          {!gate.enabled ? (
            <p id={noteId} role="note" {...stylex.props(styles.note)}>
              {text.unavailable(gate.reason)}
            </p>
          ) : null}
        </div>
      ) : null}
      <div role="status" aria-live="polite" {...stylex.props(styles.hidden)}>
        <span key={announcement.id}>{announcement.text}</span>
      </div>
    </div>
  );
}

function describeAtLive(editor: Editor | null, index: number, words: BlockControlsLabels): string {
  return editor === null || index >= editor.state.doc.childCount
    ? ""
    : describeBlock(editor.state.doc.child(index), words);
}
