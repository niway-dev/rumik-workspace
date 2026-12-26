import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useUiCopy } from "../../lib/copy/context";
import {
  SIDEBAR_LIMITS,
  resetSidebarWidth,
  setSidebarWidth,
  useSidebarWidth,
  type SidebarId,
} from "../../lib/sidebar-width-preferences";

/** Pixels one arrow key moves the edge; Shift moves it by the large step. */
export const RESIZE_STEP = 16;
export const RESIZE_STEP_LARGE = 48;

const styles = stylex.create({
  handle: {
    backgroundColor: { ":hover": v5.line, ":focus-visible": v5Accent.acc, default: "transparent" },
    bottom: 0,
    cursor: "col-resize",
    insetInlineEnd: 0,
    outlineStyle: "none",
    position: "absolute",
    top: 0,
    touchAction: "none",
    width: "4px",
    zIndex: layers.raised,
  },
});

/**
 * The drag handle on a sidebar's trailing edge. It resizes the sidebar `id` through the shared
 * width store: by pointer drag, by arrow keys (Shift for a larger step, Home and End for the
 * limits) and back to the default on a double click. The parent must be `position: relative`.
 */
export function SidebarResizeHandle({ id, label }: { id: SidebarId; label: string }) {
  const copy = useUiCopy().nav.panel;
  const width = useSidebarWidth(id);
  const { min, max } = SIDEBAR_LIMITS[id];
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const stop = useRef<(() => void) | null>(null);

  // A drag still running when the sidebar unmounts must not leave listeners behind.
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { startX: event.clientX, startWidth: width };
    // The sidebar sits on the leading edge, so a right-to-left page grows it leftwards.
    const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
    const move = (e: globalThis.PointerEvent | MouseEvent) => {
      if (drag.current === null) return;
      setSidebarWidth(id, drag.current.startWidth + direction * (e.clientX - drag.current.startX));
    };
    const end = () => {
      drag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      stop.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    stop.current = end;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? RESIZE_STEP_LARGE : RESIZE_STEP;
    if (event.key === "ArrowRight") setSidebarWidth(id, width + step);
    else if (event.key === "ArrowLeft") setSidebarWidth(id, width - step);
    else if (event.key === "Home") setSidebarWidth(id, min);
    else if (event.key === "End") setSidebarWidth(id, max);
    else return;
    event.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={copy.resizeHint}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => resetSidebarWidth(id)}
      {...stylex.props(styles.handle)}
    />
  );
}
