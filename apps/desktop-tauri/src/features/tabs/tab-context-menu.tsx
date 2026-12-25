import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { isPlainEscape } from "@rumik/web-ui";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { layers } from "@rumik/tokens/layers.stylex";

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
    fontFamily: v5.fontUi,
    fontSize: typeScale.label,
    minWidth: "176px",
    padding: "4px",
    position: "fixed",
    zIndex: layers.popover,
  },
  off: { color: v5.ink3 },
  item: {
    backgroundColor: { ":focus": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink,
    cursor: "default",
    font: "inherit",
    outlineStyle: "none",
    paddingBlock: "6px",
    paddingInline: "10px",
    textAlign: "start",
  },
});

export type TabMenuAction = "pin" | "unpin" | "duplicate" | "close" | "close-others";

/**
 * The right-click menu of one tab: a plain `role="menu"` at the pointer. A row that cannot apply
 * stays in place with `aria-disabled` (a pinned tab does not close; there may be no other tab).
 */
export function TabContextMenu({
  x,
  y,
  pinned,
  canDuplicate,
  canClose,
  canCloseOthers,
  onSelect,
  onDismiss,
}: {
  x: number;
  y: number;
  pinned: boolean;
  canDuplicate: boolean;
  canClose: boolean;
  canCloseOthers: boolean;
  onSelect(action: TabMenuAction): void;
  /** `restoreFocus` is true when the menu closes by keyboard, so focus goes back to the tab. */
  onDismiss(restoreFocus: boolean): void;
}) {
  const t = useTranslations("tabs.menu");
  const menu = useRef<HTMLDivElement>(null);
  const rows: { action: TabMenuAction; label: string; enabled: boolean }[] = [
    { action: pinned ? "unpin" : "pin", label: pinned ? t("unpin") : t("pin"), enabled: true },
    { action: "duplicate", label: t("duplicate"), enabled: canDuplicate },
    { action: "close", label: t("close"), enabled: canClose },
    { action: "close-others", label: t("closeOthers"), enabled: canCloseOthers },
  ];

  // The parent passes a new `onDismiss` on every render of the bar. The listeners read the latest
  // one through a ref, so a re-render (a sync update, a title change) never re-runs the effects,
  // and the first-item focus below happens once, when the menu opens.
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;

  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);

  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) dismiss.current(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => items[(to + items.length) % items.length]?.focus();
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (isPlainEscape(event)) onDismiss(true);
    else if (event.key === "Tab") onDismiss(true);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={menu}
      role="menu"
      aria-label={t("label")}
      onKeyDown={onKeyDown}
      {...stylex.props(styles.menu)}
      // Kept inside the window: the menu is about 180 by 150 px.
      style={{ left: Math.max(0, Math.min(x, window.innerWidth - 184)), top: Math.max(0, y) }}
    >
      {rows.map((row) => (
        <button
          key={row.action}
          type="button"
          role="menuitem"
          aria-disabled={row.enabled ? undefined : true}
          onClick={() => {
            if (row.enabled) onSelect(row.action);
          }}
          {...stylex.props(styles.item, !row.enabled && styles.off)}
        >
          {row.label}
        </button>
      ))}
    </div>
  );
}
