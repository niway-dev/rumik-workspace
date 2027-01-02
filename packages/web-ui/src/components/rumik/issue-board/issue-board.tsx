import * as stylex from "@stylexjs/stylex";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { BoardGhost, BoardCard, type BoardCardHandlers } from "./board-card";
import { BoardColumn, InsertionLine } from "./board-column";
import { useFarHeight } from "./card-window";
import {
  DRAG_THRESHOLD,
  applyPendingMoves,
  autoScrollDelta,
  columnAt,
  droppedText,
  dropIndexAt,
  isMoveSettled,
  labelOf,
  moveLift,
  nextFocus,
  resolveMove,
  slotText,
  startLift,
  stripIds,
  withoutCard,
  type BoardCardItem,
  type BoardColumnData,
  type BoardMove,
  type Lift,
} from "./board-model";
import { useUiCopy } from "../../../lib/copy/context";
import { isContextMenuKey } from "../../ui/context-menu";
import {
  issueMenuEntries,
  useIssueMenuText,
  type IssueActionsMenuProps,
} from "../issue-actions-menu";
import { type MenuEntry, RowContextMenu } from "../row-menu";
import { useVisibleIds } from "../../../lib/selection/use-visible-ids";
import { LeaseConfirm } from "./lease-confirm";
import { MoveMenu, type MenuChoice } from "./move-menu";
import { v5 } from "@rumik/tokens/v5.stylex";
import { currentOs, type ShortcutApp, type ShortcutOs } from "../../../lib/shortcuts";
import { useIssuePropertyShortcuts } from "../issue-property-shortcuts";

const styles = stylex.create({
  // Only the columns' card stacks scroll vertically (see `BoardColumn`), so the host must give the
  // board a bounded height: a flex column. The board itself scrolls sideways.
  board: {
    alignItems: "flex-start",
    boxSizing: "border-box",
    display: "flex",
    flex: "1 1 0",
    gap: "12px",
    minHeight: 0,
    minWidth: 0,
    overflowX: "auto",
    overflowY: "hidden",
    padding: "14px 16px",
  },
  dragging: { cursor: "grabbing", userSelect: "none" },
  hidden: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  help: { color: v5.ink3 },
});

/** How long a finished drop is held on screen while the host's rows have yet to show it. */
const PENDING_MOVE_TIMEOUT_MS = 5000;

export type IssueBoardProps = {
  /**
   * One column per status, empty ones included; draft creates first, then the cards in view order.
   * The board lays a finished drop over these until they show it (see `pending` below).
   */
  columns: BoardColumnData[];
  /**
   * `manual`: the column order is the cards' `sortKey`, so a drop picks a slot, draws the insertion
   * line and sends a rank. `sorted`: the view (priority, due date, ...) places a card, so a drop
   * only changes its status.
   */
  ordering: "manual" | "sorted";
  /** Why this card cannot move (read-only member, draft create, still syncing), or `null`. */
  moveBlock?: (item: BoardCardItem) => string | null;
  /**
   * Called once per move, after the lease confirm when the card is leased. It must reject when the
   * move was not written (the board then puts the card back) and resolve once it was, even if the
   * rows show it later: the board holds the drop on screen until they do, for at most 5 s.
   */
  onMove(move: BoardMove): void | Promise<unknown>;
  /** A refusal the app can toast; the board also announces it. */
  onRefuse?: (reason: string) => void;
  /** Whether the member may force-release this card's lease: offers "Release lease and move". */
  canReleaseLease?: (item: BoardCardItem) => boolean;
  onReleaseLease?: (item: BoardCardItem) => void | Promise<unknown>;
  /**
   * The issue actions of a card. When given, right click and the Menu key open one menu with "Move
   * to status" and these actions; M still opens the quick move menu.
   */
  cardActions?: (item: BoardCardItem) => IssueActionsMenuProps;
  selectedId?: string | undefined;
  selection?: { ids: ReadonlySet<string>; toggle(id: string): void } | undefined;
  onVisibleChange?: ((ids: readonly string[]) => void) | undefined;
  onOpen(item: BoardCardItem, event?: MouseEvent<HTMLElement>): void;
  onAuxClick?: (item: BoardCardItem, event: MouseEvent<HTMLElement>) => void;
  /** Omitted when the member cannot create issues: the `+` buttons are not shown. */
  onAdd?: (statusId: string) => void;
  /** Where the board's horizontal scroll starts (restored when a tab is shown again). */
  initialScrollLeft?: number;
  /** Told the board's horizontal scroll position, so the host can remember it. */
  onScrollLeft?: (left: number) => void;
  shortcutsBlocked?: boolean;
  shortcutApp?: ShortcutApp;
  shortcutOs?: ShortcutOs;
};

type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
type Ghost = { x: number; y: number; width: number; height: number; outside: boolean };
/** The rendered ghost only changes when the target's outside state changes; x/y move via the DOM. */
type GhostBox = { width: number; height: number; outside: boolean };
type ShownTarget = { statusId: string; index: number; outside: boolean };
type Press = {
  item: BoardCardItem;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  started: boolean;
};

/** Places the drag ghost with one GPU transform; the stylesheet keeps its scale. */
function placeGhost(element: HTMLDivElement, ghost: Pick<Ghost, "x" | "y">): void {
  element.style.transform = `translate3d(${ghost.x}px, ${ghost.y}px, 0) scale(1.02)`;
}

/** One card's place: only a card near the screen, or a kept one, gets content and a menu. */
function BoardSlot({
  id,
  keep,
  children,
}: {
  id: string;
  keep: boolean;
  children(farHeight: number | null): ReactNode;
}) {
  return children(useFarHeight(id, keep));
}

/** `pending` without the given moves; the same map when none of them is the card's current one. */
function without(
  pending: ReadonlyMap<string, BoardMove>,
  moves: readonly BoardMove[],
): ReadonlyMap<string, BoardMove> {
  const mine = moves.filter((move) => pending.get(move.item.id) === move);
  if (mine.length === 0) return pending;
  const next = new Map(pending);
  for (const move of mine) next.delete(move.item.id);
  return next;
}

/**
 * The shared kanban board of web and desktop: a column per status, cards moved by the pointer
 * (pointer events, never the HTML5 drag API: Tauri's file-drop handler breaks that on Windows) or
 * by the keyboard, in one tab stop with roving focus.
 *
 * It decides nothing about writing: a finished drop reaches `onMove` as a `BoardMove`, and the
 * screen sends the one `updateIssue` patch.
 *
 * The rows reach `columns` through a local replica that applies a write a moment after the drop.
 * Until then the board keeps the move in memory and renders it over `columns`, so the card lands
 * in its slot at once instead of snapping back and jumping later.
 */
export function IssueBoard({
  columns: sourceColumns,
  ordering,
  moveBlock,
  onMove,
  onRefuse,
  canReleaseLease,
  onReleaseLease,
  cardActions,
  selectedId,
  selection,
  onVisibleChange,
  onOpen,
  onAuxClick,
  onAdd,
  initialScrollLeft,
  onScrollLeft,
  shortcutsBlocked = false,
  shortcutApp,
  shortcutOs,
}: IssueBoardProps) {
  const manual = ordering === "manual";
  const ui = useUiCopy().issues;
  const copy = ui.board;
  const propertyCopy = ui.peek;
  const dueDateCopy = ui.dates;
  const menuText = useIssueMenuText();
  const helpId = useId();
  const boardRef = useRef<HTMLDivElement>(null);
  const columnEls = useRef(new Map<string, HTMLElement>());

  const [lift, setLift] = useState<Lift | null>(null);
  const [ghost, setGhost] = useState<GhostBox | null>(null);
  const [press, setPress] = useState<string | null>(null);
  const [rovingId, setRovingId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const [menu, setMenu] = useState<{ item: BoardCardItem; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<BoardMove | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Finished drops the rows in `sourceColumns` do not show yet, by card id. A newer move of a card
  // replaces its older one; an entry leaves when the rows show it, when its write fails, or after
  // PENDING_MOVE_TIMEOUT_MS so a write that never lands cannot pin a card in a column it is not in.
  const [pending, setPending] = useState<ReadonlyMap<string, BoardMove>>(() => new Map());
  // The strips the member opened or folded this screen session, by status id; a column not here
  // starts as its default (see `isStripColumn`).
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const pendingTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const columns = useMemo(
    () => applyPendingMoves(sourceColumns, pending, manual),
    [sourceColumns, pending, manual],
  );

  // The handlers below outlive a render (window listeners), so they read the latest props here.
  const latest = useRef({ columns, manual, moveBlock, onMove, onRefuse });
  latest.current = { columns, manual, moveBlock, onMove, onRefuse };
  const session = useRef<Press | null>(null);
  const drag = useRef<{ lift: Lift; ghost: Ghost } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const shownTarget = useRef<ShownTarget | null>(null);
  const cardHandlersRef = useRef<BoardCardHandlers | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const pendingFocus = useRef<string | null>(null);
  const keepFocus = useRef<{ id: string; until: number } | null>(null);

  // The rows caught up: the card is where the move put it, so the overlay is not needed.
  useEffect(() => {
    if (pending.size === 0) return;
    const settled = [...pending.values()].filter((move) =>
      isMoveSettled(sourceColumns, move, manual),
    );
    if (settled.length > 0) setPending((now) => without(now, settled));
  }, [sourceColumns, pending, manual]);

  useEffect(() => {
    const timers = pendingTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  const allItems = useMemo(() => columns.flatMap((column) => column.items), [columns]);
  const strips = useMemo(() => stripIds(columns, opened), [columns, opened]);
  // The tab stop is a card on screen: a card in a strip is not rendered, so it cannot take focus.
  const shownItems = useMemo(
    () => columns.filter((column) => !strips.has(column.status.id)).flatMap((c) => c.items),
    [columns, strips],
  );
  useVisibleIds(
    shownItems.map((item) => item.id),
    onVisibleChange,
  );
  const activeId =
    rovingId !== null && shownItems.some((item) => item.id === rovingId)
      ? rovingId
      : (shownItems.find((item) => !item.draft)?.id ?? shownItems[0]?.id ?? null);

  const say = useCallback((text: string) => setLive(text), []);

  // A remembered scroll position is applied once, when the board mounts.
  useLayoutEffect(() => {
    if (initialScrollLeft !== undefined && boardRef.current !== null)
      boardRef.current.scrollLeft = initialScrollLeft;
    // Only on mount: later scrolls come from the member.
  }, []);

  // Focus follows a move: the card may have changed column, so wait for the render that holds it.
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    if (id !== null) {
      const el = boardRef.current?.querySelector<HTMLElement>(`[data-board-card="${id}"]`);
      if (el !== null && el !== undefined) {
        pendingFocus.current = null;
        el.focus();
      }
    }
    // The replica applies a move a moment after the drop: the card then remounts in its new column
    // and the browser drops focus on the page. Give it back, but only when nothing else took it.
    const kept = keepFocus.current;
    if (kept !== null && Date.now() > kept.until) keepFocus.current = null;
    else if (
      kept !== null &&
      (document.activeElement === document.body || document.activeElement === null)
    ) {
      boardRef.current?.querySelector<HTMLElement>(`[data-board-card="${kept.id}"]`)?.focus();
    }
  });

  useEffect(() => {
    if (flashId === null) return;
    const timer = setTimeout(() => setFlashId(null), 700);
    return () => clearTimeout(timer);
  }, [flashId]);

  const focusCard = (id: string) => {
    setRovingId(id);
    pendingFocus.current = id;
    boardRef.current?.querySelector<HTMLElement>(`[data-board-card="${id}"]`)?.focus();
  };

  const refuse = (reason: string) => {
    say(reason);
    latest.current.onRefuse?.(reason);
  };

  /** Drops a pending move; one that a newer move of the same card replaced is left alone. */
  const settle = (move: BoardMove) => setPending((now) => without(now, [move]));

  /**
   * Shows the move at once, sends it and keeps focus on the card, which flashes once. The screen's
   * write lands in the replica a moment later, so the board holds the move as `pending` until its
   * `columns` show it (or the write fails, or the timeout passes).
   */
  const commit = async (move: BoardMove) => {
    const { columns: current, manual: isManual } = latest.current;
    const status = current.find((column) => column.status.id === move.statusId)?.status;
    setPending((now) => new Map(now).set(move.item.id, move));
    const timer = setTimeout(() => {
      pendingTimers.current.delete(timer);
      settle(move);
    }, PENDING_MOVE_TIMEOUT_MS);
    pendingTimers.current.add(timer);
    focusCard(move.item.id);
    keepFocus.current = { id: move.item.id, until: Date.now() + 3000 };
    setFlashId(move.item.id);
    if (status !== undefined) say(droppedText(move, status, isManual, copy));
    try {
      await latest.current.onMove(move);
    } catch {
      // The screen owns the error message. A rejection means the move was not written (that is
      // the `onMove` contract), so the card goes back to its column.
      settle(move);
    }
  };

  const request = (move: BoardMove) => {
    if (move.item.lease != null) setConfirm(move);
    else void commit(move);
  };

  const finish = (item: BoardCardItem, announceCancel: boolean) => {
    setLift(null);
    setGhost(null);
    drag.current = null;
    shownTarget.current = null;
    if (announceCancel) say(copy.moveCancelled({ item: labelOf(item) }));
    focusCard(item.id);
  };

  // --- Pointer -----------------------------------------------------------------------------

  /** The slot under the pointer, from the live layout: column boxes, then card middles. */
  const track = (x: number, y: number, press: Press) => {
    const board = boardRef.current;
    if (board === null) return;
    const boardBox = board.getBoundingClientRect();
    const boxes = [...columnEls.current.entries()].map(([id, el]) => {
      const box = el.getBoundingClientRect();
      return { id, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    });
    const over = columnAt(boardBox, boxes, x, y);
    const base = drag.current?.lift ?? startLift(latest.current.columns, press.item.id);
    if (base === null) return;
    let next = base;
    if (over !== null) {
      const cardEls = [
        ...(columnEls.current.get(over)?.querySelectorAll<HTMLElement>("[data-board-card]") ?? []),
      ].filter((el) => el.dataset.boardCard !== press.item.id);
      const middles = cardEls.map((el) => {
        const box = el.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      // A column with no card on screen (a strip, or an empty column) takes the card at its end.
      const others = latest.current.columns
        .find((column) => column.status.id === over)
        ?.items.filter((item) => item.id !== press.item.id).length;
      const index = cardEls.length === 0 ? (others ?? 0) : dropIndexAt(middles, y);
      next = { ...base, statusId: over, index };
    }
    const nextGhost: Ghost = {
      x: x - press.offsetX,
      y: y - press.offsetY,
      width: press.width,
      height: press.height,
      outside: over === null,
    };
    drag.current = { lift: next, ghost: nextGhost };
    if (ghostRef.current !== null) placeGhost(ghostRef.current, nextGhost);

    // The DOM already follows the pointer; React commits only when the drop target changes.
    const shown = shownTarget.current;
    if (
      shown === null ||
      shown.statusId !== next.statusId ||
      shown.index !== next.index ||
      shown.outside !== nextGhost.outside
    ) {
      shownTarget.current = {
        statusId: next.statusId,
        index: next.index,
        outside: nextGhost.outside,
      };
      setLift(next);
      setGhost((current) => {
        if (
          current !== null &&
          current.width === press.width &&
          current.height === press.height &&
          current.outside === nextGhost.outside
        ) {
          return current;
        }
        return {
          width: press.width,
          height: press.height,
          outside: nextGhost.outside,
        };
      });
    }
  };

  const dragging = ghost !== null;
  useEffect(() => {
    if (press === null) return;
    const end = () => {
      session.current = null;
      pointer.current = null;
      setPress(null);
    };
    const onMovePointer = (event: PointerEvent) => {
      const s = session.current;
      if (s === null || event.pointerId !== s.pointerId) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      if (!s.started) {
        if (Math.hypot(event.clientX - s.startX, event.clientY - s.startY) < DRAG_THRESHOLD) return;
        const reason = latest.current.moveBlock?.(s.item) ?? null;
        if (reason !== null) {
          refuse(reason);
          end();
          return;
        }
        s.started = true;
        suppressClick.current = true;
        say(copy.dragging({ item: labelOf(s.item) }));
      }
      track(event.clientX, event.clientY, s);
    };
    const onUp = (event: PointerEvent) => {
      const s = session.current;
      if (s === null || event.pointerId !== s.pointerId) return;
      if (event.type === "pointercancel") {
        const held = drag.current;
        end();
        if (!s.started || held === null) return;
        setTimeout(() => (suppressClick.current = false), 0);
        finish(s.item, true);
        return;
      }
      if (s.started) {
        // The rows may have changed under the drag (replica update, folded column): a gone
        // source card cancels instead of dropping anything stale.
        const sourceExists = latest.current.columns.some((column) =>
          column.items.some((item) => item.id === s.item.id),
        );
        if (!sourceExists) {
          setTimeout(() => (suppressClick.current = false), 0);
          end();
          finish(s.item, true);
          return;
        }
        const at =
          Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
            ? { x: event.clientX, y: event.clientY }
            : pointer.current;
        if (at !== null) {
          pointer.current = at;
          // Recompute the slot from the live layout right before resolving the drop.
          track(at.x, at.y, s);
        }
      }
      const held = drag.current;
      end();
      if (!s.started) return;
      setTimeout(() => (suppressClick.current = false), 0);
      if (held === null) {
        finish(s.item, true);
        return;
      }
      if (held.ghost.outside) {
        finish(s.item, true);
        return;
      }
      const move = resolveMove(latest.current.columns, held.lift, latest.current.manual);
      finish(s.item, false);
      if (move === null) say(copy.stays({ item: labelOf(s.item) }));
      else request(move);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      const s = session.current;
      if (event.key !== "Escape" || s === null) return;
      event.preventDefault();
      const held = drag.current;
      end();
      if (s.started && held !== null) {
        setTimeout(() => (suppressClick.current = false), 0);
        finish(s.item, true);
      }
    };
    window.addEventListener("pointermove", onMovePointer);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMovePointer);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey);
    };
    // The handlers read everything else through refs, so only a new press re-attaches them.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [press]);

  // Within 48px of an edge the board scrolls sideways and the column under the pointer scrolls its
  // cards; the slot is then worked out again.
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    const tick = () => {
      const board = boardRef.current;
      const p = pointer.current;
      const s = session.current;
      if (board !== null && p !== null && s !== null) {
        const box = board.getBoundingClientRect();
        let moved = false;
        const across = autoScrollDelta(p.x, box.left, box.right);
        if (across !== 0) {
          board.scrollLeft += across;
          moved = true;
        }
        const held = drag.current;
        const cards =
          held === null || held.ghost.outside
            ? null
            : columnEls.current
                .get(held.lift.statusId)
                ?.querySelector<HTMLElement>("[data-board-cards]");
        if (cards != null) {
          const { top, bottom } = cards.getBoundingClientRect();
          // Over the column's header or under its last row counts as being at that edge.
          const down = autoScrollDelta(Math.min(Math.max(p.y, top), bottom), top, bottom);
          const before = cards.scrollTop;
          if (down !== 0) cards.scrollTop += down;
          if (cards.scrollTop !== before) moved = true;
        }
        if (moved) track(p.x, p.y, s);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);

  const onPointerDown = (item: BoardCardItem, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || lift !== null || session.current !== null) return;
    if ((event.target as Element).closest("a") !== null) return;
    const box = event.currentTarget.getBoundingClientRect();
    session.current = {
      item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - box.left,
      offsetY: event.clientY - box.top,
      width: box.width,
      height: box.height,
      started: false,
    };
    setPress(item.id);
  };

  // --- Keyboard and menu -------------------------------------------------------------------

  const tryLift = (item: BoardCardItem) => {
    const reason = moveBlock?.(item) ?? null;
    if (reason !== null) {
      refuse(reason);
      return;
    }
    const next = startLift(columns, item.id);
    if (next === null) return;
    setLift(next);
    say(slotText(columns, next, manual, "Picked up", copy));
  };

  const drop = (item: BoardCardItem, held: Lift) => {
    const move = resolveMove(columns, held, manual);
    setLift(null);
    if (move === null) {
      say(copy.stays({ item: labelOf(item) }));
      focusCard(item.id);
    } else request(move);
  };

  const onKeyDown = (item: BoardCardItem, event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || menu !== null) return;
    const key = event.key;
    const arrow =
      key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
    if (lift !== null && lift.id === item.id) {
      if (arrow) {
        event.preventDefault();
        const next = moveLift(columns, lift, key as ArrowKey, manual, strips);
        if (next !== lift) {
          setLift(next);
          say(slotText(columns, next, manual, "Moved to", copy));
        }
      } else if (key === " " || key === "Enter") {
        event.preventDefault();
        drop(item, lift);
      } else if (key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(item, true);
      } else if (isContextMenuKey(event)) {
        event.preventDefault();
      }
      return;
    }
    if (arrow) {
      event.preventDefault();
      const id = nextFocus(columns, item.id, key as ArrowKey, strips);
      if (id !== null) focusCard(id);
    } else if (key === " ") {
      event.preventDefault();
      tryLift(item);
    } else if (key === "Enter") {
      event.preventDefault();
      onOpen(item);
    } else if (
      key === "m" ||
      key === "M" ||
      (cardActions === undefined && isContextMenuKey(event))
    ) {
      event.preventDefault();
      openMenu(item, event.currentTarget.getBoundingClientRect());
    }
  };

  const openMenu = (item: BoardCardItem, at: { left: number; top: number }) => {
    const reason = moveBlock?.(item) ?? null;
    if (reason !== null) {
      refuse(reason);
      return;
    }
    setMenu({ item, x: at.left + 12, y: at.top + 12 });
  };

  const moveCardTo = (item: BoardCardItem, choice: MenuChoice) => {
    const { columns: current, manual: isManual } = latest.current;
    const base = startLift(current, item.id);
    if (base === null) return;
    const size = (statusId: string) =>
      withoutCard(current.find((c) => c.status.id === statusId)?.items ?? [], item.id).length;
    const target: Lift =
      choice.kind === "column"
        ? { ...base, statusId: choice.statusId, index: isManual ? size(choice.statusId) : 0 }
        : { ...base, index: choice.kind === "top" ? 0 : size(base.statusId) };
    const move = resolveMove(current, target, isManual);
    if (move === null) {
      say(copy.stays({ item: labelOf(item) }));
      focusCard(item.id);
    } else request(move);
  };

  const movedStatusActions = (
    item: BoardCardItem,
    actions: IssueActionsMenuProps,
    menu?: { movesFocus?: boolean; extra?: MenuEntry[] },
  ): IssueActionsMenuProps => {
    const status = actions.properties?.status;
    if (status === undefined) return actions;
    return {
      ...actions,
      properties: {
        // See docs/features/issues.md (Row and card menus).
        ...actions.properties,
        status: {
          ...status,
          ...(menu?.movesFocus === true ? { movesFocus: true } : {}),
          block: moveBlock?.(item) ?? status.block ?? null,
          onChange: (statusId: string) => moveCardTo(item, { kind: "column", statusId }),
          ...(menu?.extra === undefined ? {} : { extra: menu.extra }),
        },
      },
    };
  };

  const shortcutMenu = useIssuePropertyShortcuts({
    ...(shortcutApp === undefined ? {} : { app: shortcutApp }),
    os: shortcutOs ?? currentOs(),
    enabled: !shortcutsBlocked && cardActions !== undefined,
    selectedCount: selection?.ids.size ?? 0,
    ...(selection === undefined ? {} : { selectedIds: selection.ids }),
    selectionProperties: () => null,
    focusedKinds: ["card"],
    actionsOf: (issueId) => {
      if (cardActions === undefined) return null;
      const item = allItems.find((entry) => entry.id === issueId);
      return item === undefined ? null : movedStatusActions(item, cardActions(item));
    },
  });

  const choose = (choice: MenuChoice) => {
    if (menu === null) return;
    setMenu(null);
    moveCardTo(menu.item, choice);
  };

  const cardLabelBase = useRef<readonly string[] | undefined>(undefined);

  const moveEntries = (item: BoardCardItem): MenuEntry[] => {
    if (!manual) return [];
    const to = (id: string, label: string, choice: MenuChoice): MenuEntry => ({
      kind: "item",
      id,
      label,
      movesFocus: true,
      onSelect: () => moveCardTo(item, choice),
    });
    return [
      { kind: "separator", id: "slots" },
      to("top", copy.topOfColumn, { kind: "top" }),
      to("bottom", copy.bottomOfColumn, { kind: "bottom" }),
    ];
  };

  const cardEntries = (
    item: BoardCardItem,
    actions: IssueActionsMenuProps,
    labelsBase?: readonly string[],
  ): MenuEntry[] => {
    if (actions.selection !== undefined) return actions.selection();
    const props = movedStatusActions(item, actions, {
      movesFocus: true,
      extra: moveEntries(item),
    });
    return issueMenuEntries(
      props,
      { ...menuText, ...actions.labels },
      { propertyCopy, dueDateCopy, labelsBase },
    );
  };

  // Keep a waiting press from outliving the menu, or the card drags under it: docs/features/issues.md
  const dropPress = () => {
    if (session.current === null || session.current.started) return;
    session.current = null;
    setPress(null);
  };

  const closeMenu = useCallback(() => {
    setMenu((open) => {
      if (open !== null) pendingFocus.current = open.item.id;
      return null;
    });
  }, []);

  const releaseAndMove = async () => {
    if (confirm === null || onReleaseLease === undefined) return;
    setConfirming(true);
    try {
      await onReleaseLease(confirm.item);
    } catch {
      setConfirming(false);
      refuse(copy.releaseFailed({ item: labelOf(confirm.item) }));
      return;
    }
    const move = confirm;
    setConfirming(false);
    setConfirm(null);
    void commit(move);
  };

  // --- Render ------------------------------------------------------------------------------

  const lifted = lift?.id ?? null;
  const pointerDrag = ghost !== null;
  const ghostItem =
    pointerDrag && lift !== null ? allItems.find((i) => i.id === lift.id) : undefined;
  const setGhostElement = useCallback((element: HTMLDivElement | null) => {
    ghostRef.current = element;
    const current = drag.current;
    // The ghost mounts already positioned, before paint, from the latest pointer coordinates.
    if (element !== null && current !== null) placeGhost(element, current.ghost);
  }, []);
  const cardHandlers = useMemo<BoardCardHandlers>(
    () => ({
      open: (item, event) => cardHandlersRef.current!.open(item, event),
      auxClick: (item, event) => cardHandlersRef.current!.auxClick(item, event),
      pointerDown: (item, event) => cardHandlersRef.current!.pointerDown(item, event),
      keyDown: (item, event) => cardHandlersRef.current!.keyDown(item, event),
      contextMenu: (item, event) => cardHandlersRef.current!.contextMenu(item, event),
      focus: (item, far) => cardHandlersRef.current!.focus(item, far),
      blur: (item) => cardHandlersRef.current!.blur(item),
    }),
    [],
  );
  cardHandlersRef.current = {
    open: (item, event) => {
      if (suppressClick.current) return;
      if (selection !== undefined && (event?.metaKey || event?.ctrlKey)) selection.toggle(item.id);
      else onOpen(item, event);
    },
    auxClick: (item, event) => {
      onAuxClick?.(item, event);
    },
    pointerDown: (item, event) => onPointerDown(item, event),
    keyDown: (item, event) => onKeyDown(item, event),
    contextMenu: (item, event) => {
      if (cardActions !== undefined) return;
      event.preventDefault();
      openMenu(item, { left: event.clientX - 12, top: event.clientY - 12 });
    },
    focus: (item, far) => {
      if (far) pendingFocus.current = item.id;
      setRovingId(item.id);
    },
    blur: (item) => {
      if (lifted === item.id && !pointerDrag) {
        setLift(null);
        say(copy.moveCancelled({ item: labelOf(item) }));
      }
    },
  };

  return (
    <>
      <div
        ref={boardRef}
        role="region"
        aria-label={copy.board}
        onScroll={
          onScrollLeft === undefined
            ? undefined
            : (event) => onScrollLeft(event.currentTarget.scrollLeft)
        }
        {...stylex.props(styles.board, pointerDrag && styles.dragging)}
      >
        {columns.map((column) => {
          const { status, items } = column;
          const strip = strips.has(status.id);
          const visible = lift === null ? items : withoutCard(items, lift.id);
          const isTarget = lift !== null && lift.statusId === status.id;
          // Hovering a sorted view over the card's own column changes nothing: stay neutral.
          const neutral = isTarget && !manual && lift!.statusId === lift!.fromStatusId;
          const showLine =
            isTarget && manual && lift !== null && !(ghost?.outside ?? false) && !strip;
          let slot = 0;
          return (
            <BoardColumn
              key={status.id}
              status={status}
              count={items.filter((item) => !item.draft).length}
              drafts={items.filter((item) => item.draft).length}
              target={isTarget && !neutral && !(ghost?.outside ?? false)}
              columnRef={(el) => {
                if (el === null) columnEls.current.delete(status.id);
                else columnEls.current.set(status.id, el);
              }}
              strip={strip}
              onToggle={() => setOpened((now) => new Map(now).set(status.id, strip))}
              onAdd={onAdd === undefined ? undefined : () => onAdd(status.id)}
            >
              {strip
                ? null
                : items.map((item) => {
                    const isLifted = lift !== null && item.id === lift.id;
                    const here = isLifted ? -1 : slot++;
                    const card = (farHeight: number | null) => (
                      <BoardCard
                        item={item}
                        selected={item.id === selectedId}
                        checked={selection?.ids.has(item.id) ?? false}
                        roving={item.id === activeId}
                        lifted={isLifted && !pointerDrag}
                        flash={item.id === flashId}
                        placeholderHeight={isLifted && pointerDrag ? (ghost?.height ?? 0) : null}
                        describedBy={helpId}
                        handlers={cardHandlers}
                        farHeight={farHeight}
                      />
                    );
                    return (
                      <Fragment key={item.id}>
                        {showLine && here === lift!.index ? <InsertionLine /> : null}
                        <BoardSlot id={item.id} keep={item.id === activeId || isLifted}>
                          {(farHeight) =>
                            cardActions === undefined || farHeight !== null ? (
                              card(farHeight)
                            ) : (
                              <RowContextMenu
                                label={menuText.menu}
                                entries={() =>
                                  cardEntries(item, cardActions(item), cardLabelBase.current)
                                }
                                onOpenChange={(open) => {
                                  if (open) {
                                    dropPress();
                                    cardLabelBase.current =
                                      cardActions(item).properties?.labels?.value;
                                  } else {
                                    cardLabelBase.current = undefined;
                                  }
                                }}
                              >
                                {card(null)}
                              </RowContextMenu>
                            )
                          }
                        </BoardSlot>
                      </Fragment>
                    );
                  })}
              {strip || !showLine || lift!.index < visible.length ? null : <InsertionLine />}
            </BoardColumn>
          );
        })}
      </div>
      {ghostItem === undefined || ghost === null ? null : (
        <BoardGhost item={ghostItem} width={ghost.width} ghostRef={setGhostElement} />
      )}
      {menu === null ? null : (
        <MoveMenu
          columns={columns}
          currentStatusId={menu.item.statusId}
          manual={manual}
          x={menu.x}
          y={menu.y}
          onChoose={choose}
          onClose={closeMenu}
        />
      )}
      <LeaseConfirm
        move={confirm}
        canRelease={
          confirm !== null &&
          onReleaseLease !== undefined &&
          canReleaseLease?.(confirm.item) === true
        }
        busy={confirming}
        onMoveAnyway={() => {
          const move = confirm;
          setConfirm(null);
          if (move !== null) void commit(move);
        }}
        onReleaseAndMove={() => void releaseAndMove()}
        onCancel={() => {
          if (confirm !== null) {
            say(copy.notMoved({ item: labelOf(confirm.item) }));
            focusCard(confirm.item.id);
          }
          setConfirm(null);
        }}
      />
      {shortcutMenu}
      <p id={helpId} {...stylex.props(styles.hidden)}>
        {copy.help}
      </p>
      <div role="status" aria-live="polite" aria-atomic {...stylex.props(styles.hidden)}>
        {live}
      </div>
    </>
  );
}
