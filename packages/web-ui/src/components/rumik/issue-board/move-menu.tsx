import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { useEffect, type KeyboardEvent } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { useUiCopy } from "../../../lib/copy/context";
import type { BoardColumnData } from "./board-model";

const styles = stylex.create({
  menu: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.menu,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.ui,
    minWidth: "200px",
    padding: "4px",
    position: "fixed",
    zIndex: layers.popover,
  },
  heading: { color: v5.ink3, fontSize: typeScale.small, padding: "6px 8px 4px" },
  item: {
    alignItems: "center",
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: { ":disabled": v5.ink3, default: v5.ink },
    cursor: { ":disabled": "default", default: "pointer" },
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    outlineColor: v5Accent.acc,
    padding: "6px 8px",
    textAlign: "left",
    width: "100%",
  },
  hint: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption, minWidth: "14px" },
  separator: { backgroundColor: v5.line, height: "1px", margin: "4px 0" },
});

/** What a menu row asks for: a column's bottom, or the top or bottom of the card's own column. */
export type MenuChoice =
  | { kind: "column"; statusId: string }
  | { kind: "top" }
  | { kind: "bottom" };

type Props = {
  columns: BoardColumnData[];
  currentStatusId: string;
  /** Manual order adds Top and Bottom: a sorted view places the card itself. */
  manual: boolean;
  x: number;
  y: number;
  onChoose(choice: MenuChoice): void;
  onClose(): void;
};

/**
 * "Move to…": the keyboard and right-click way to move a card without dragging. Keys `1`-`9` pick a
 * column (the card goes to its bottom in manual order), `T` and `B` send it to the top or bottom
 * of its own column in manual order, arrows and Enter walk the rows, Escape closes.
 */
export function MoveMenu({ columns, currentStatusId, manual, x, y, onChoose, onClose }: Props) {
  const copy = useUiCopy().issues.board;
  const layer = useKeyboardLayer<HTMLDivElement>({ open: true, onEscape: onClose });
  const root = layer.ref;

  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [onClose, root]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    layer.onKeyDown(event);
    if (event.defaultPrevented) return;
    const buttons = [
      ...(root.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Tab") {
      onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(at + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      buttons.at(event.key === "Home" ? 0 : -1)?.focus();
    } else if (/^[1-9]$/.test(event.key)) {
      const column = columns[Number(event.key) - 1];
      if (column !== undefined && column.status.id !== currentStatusId) {
        event.preventDefault();
        onChoose({ kind: "column", statusId: column.status.id });
      }
    } else if (manual && (event.key === "t" || event.key === "T")) {
      event.preventDefault();
      onChoose({ kind: "top" });
    } else if (manual && (event.key === "b" || event.key === "B")) {
      event.preventDefault();
      onChoose({ kind: "bottom" });
    }
  };

  return (
    <div
      ref={root}
      role="menu"
      aria-label={copy.moveTo}
      onKeyDown={onKeyDown}
      style={{ left: Math.max(8, x), top: Math.max(8, y) }}
      {...stylex.props(styles.menu)}
    >
      <div aria-hidden {...stylex.props(styles.heading)}>
        {copy.moveToEllipsis}
      </div>
      {columns.slice(0, 9).map((column, index) => (
        <button
          key={column.status.id}
          type="button"
          role="menuitem"
          disabled={column.status.id === currentStatusId}
          onClick={() => onChoose({ kind: "column", statusId: column.status.id })}
          {...stylex.props(styles.item)}
        >
          <span aria-hidden {...stylex.props(styles.hint)}>
            {index + 1}
          </span>
          {column.status.name}
        </button>
      ))}
      {manual ? (
        <>
          <div role="separator" {...stylex.props(styles.separator)} />
          <button
            type="button"
            role="menuitem"
            onClick={() => onChoose({ kind: "top" })}
            {...stylex.props(styles.item)}
          >
            <span aria-hidden {...stylex.props(styles.hint)}>
              T
            </span>
            {copy.topOfColumn}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => onChoose({ kind: "bottom" })}
            {...stylex.props(styles.item)}
          >
            <span aria-hidden {...stylex.props(styles.hint)}>
              B
            </span>
            {copy.bottomOfColumn}
          </button>
        </>
      ) : null}
    </div>
  );
}
