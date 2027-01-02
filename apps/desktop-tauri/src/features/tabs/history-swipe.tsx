import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { layers } from "@rumik/tokens/layers.stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useDesktopTabs } from "./desktop-tabs-provider";
import { isMac } from "./native-window";
import { isModalOpen } from "./shortcuts";
import { createSwipeTracker, scrollsSideways, type SwipeDirection } from "./swipe-tracker";
import { canGoBack, canGoForward } from "./tabs-reducer";

const styles = stylex.create({
  badge: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink,
    display: "flex",
    height: "40px",
    justifyContent: "center",
    marginTop: "-20px",
    pointerEvents: "none",
    position: "fixed",
    top: "50%",
    width: "40px",
    zIndex: layers.popover,
  },
  back: { left: "12px" },
  forward: { right: "12px" },
  /** Follows the fingers while they move; only the way out is animated. */
  leaving: {
    transitionDuration: motion.menuExit,
    transitionProperty: "opacity, transform",
    transitionTimingFunction: motion.easeExit,
  },
  at: (opacity: number, transform: string) => ({
    opacity,
    transform: { default: transform, [motion.reducedMotion]: "none" },
  }),
});

/** How far off its place the badge starts, in pixels. */
const SLIDE_PX = 32;

/**
 * Back and Forward with a two-finger swipe on the trackpad, on the active tab's own history. It
 * goes through the provider's `dispatch`, so unsaved text is guarded as with the arrows, and it
 * stands down while a dialog or the leave bar is open, as the shortcuts do. The badge at the edge
 * shows how far the swipe is; the arrows are the accessible control, so it says nothing.
 */
export function HistorySwipe() {
  const tabs = useDesktopTabs();
  const latest = useRef(tabs);
  latest.current = tabs;
  const [swipe, setSwipe] = useState<{ direction: SwipeDirection; progress: number } | null>(null);

  useEffect(() => {
    if (!isMac()) return;
    const tracker = createSwipeTracker({
      canStep: (direction, target) => {
        const { active, pendingLeave } = latest.current;
        if (active === null || pendingLeave !== null || isModalOpen(document)) return false;
        const can = direction === "back" ? canGoBack(active.tab) : canGoForward(active.tab);
        return can && !scrollsSideways(target, direction);
      },
      onProgress: (direction, progress) => setSwipe({ direction, progress }),
      onEnd: () => setSwipe((current) => (current === null ? null : { ...current, progress: 0 })),
      onCommit: (direction) => latest.current.dispatch({ type: direction }),
    });
    const onWheel = (event: WheelEvent) => {
      if (!event.defaultPrevented) tracker.wheel(event);
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel);
      tracker.cancel();
    };
  }, []);

  if (swipe === null) return null;
  const { direction, progress } = swipe;
  const offset = (1 - progress) * SLIDE_PX * (direction === "back" ? -1 : 1);
  return createPortal(
    <div
      aria-hidden="true"
      data-history-swipe={direction}
      {...stylex.props(
        styles.badge,
        styles[direction],
        progress === 0 && styles.leaving,
        styles.at(progress, `translateX(${offset}px)`),
      )}
    >
      <svg width="16" height="16" viewBox="0 0 14 14" fill="none" stroke="currentColor">
        <path d={direction === "back" ? "M8.5 3 4.5 7l4 4" : "M5.5 3l4 4-4 4"} strokeWidth="1.5" />
      </svg>
    </div>,
    document.body,
  );
}
