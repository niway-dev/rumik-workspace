import { useEffect, useRef, useState } from "react";
import type { StyleXStyles } from "@stylexjs/stylex";
import { overlayMotion, type TransitionStatus } from "./motion";

/*
 * Presence for a panel that is not a Base UI popup (the peek drawer is an `<aside>` the screen
 * mounts while `?peek=` is set). Base UI hands popups a `transitionStatus` and keeps them mounted
 * while they leave; this hook does the same for a plain element, so the drawer uses the one
 * `sheet` motion of `overlayMotion` and no duration of its own.
 *
 * Added by the peek drawer PR; it belongs next to `motion.tsx` and is meant to move into the
 * foundation with it.
 */

/** A leave that never reports `transitionend` (reduced motion off-screen, a test DOM) still ends. */
const LEAVE_FALLBACK_MS = 260;

export type SheetPresence = {
  /** Render the panel while this is true. */
  mounted: boolean;
  /** The sheet motion styles for the current phase; spread them into `stylex.props`. */
  motion: StyleXStyles[];
  /** Put on the panel: ends the leave as soon as its own transition finishes. */
  onTransitionEnd(event: { target: unknown; currentTarget: unknown }): void;
};

/**
 * `open` turns the panel on and off. It mounts in the `starting` state, moves to rest on the next
 * frame (the transition runs), and on close plays the exit before reporting `mounted: false`.
 */
export function useSheetPresence(
  open: boolean,
  kind: "sheet-right" | "sheet-left" | "panel-right" = "sheet-right",
) {
  const [status, setStatus] = useState<TransitionStatus | "closed">(open ? "idle" : "closed");
  const first = useRef(true);

  useEffect(() => {
    // The panel that is already open when the screen mounts (a shared link) simply appears.
    if (first.current) {
      first.current = false;
      if (open) return;
    }
    if (open) {
      setStatus("starting");
      // Two frames: the hidden state has to be painted before the move to rest can transition.
      let inner = 0;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => setStatus("idle"));
      });
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
      };
    }
    setStatus((current) => (current === "closed" ? current : "ending"));
    const timer = setTimeout(() => setStatus("closed"), LEAVE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const mounted = open || status !== "closed";
  const phase: TransitionStatus = open
    ? status === "starting" || status === "closed" || status === "ending"
      ? "starting"
      : "idle"
    : status === "closed"
      ? undefined
      : "ending";

  const presence: SheetPresence = {
    mounted,
    motion: overlayMotion(kind, phase),
    onTransitionEnd: (event) => {
      if (!open && event.target === event.currentTarget) setStatus("closed");
    },
  };
  return presence;
}
