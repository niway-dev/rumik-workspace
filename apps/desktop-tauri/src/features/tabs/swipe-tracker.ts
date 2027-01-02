/**
 * Reads a two-finger horizontal swipe out of wheel events, for Back and Forward. WebKit's own
 * gesture walks the page's URL history, which the tabs do not use, and the web never learns when
 * the fingers lift. So a gesture here is a run of wheel events with no pause, and it commits when
 * it has travelled far enough instead of on release.
 */

export type SwipeDirection = "back" | "forward";

/** Travel, in CSS pixels, that turns a swipe into a step. Under it, pausing cancels. */
export const COMMIT_PX = 200;
/** A pause this long ends the gesture. */
export const QUIET_MS = 180;
/** Travel needed before the gesture is called horizontal or not. */
const AXIS_PX = 12;
/** How much more horizontal than vertical it must be: a slanted scroll is still a scroll. */
const AXIS_RATIO = 2;
/** After a step, momentum keeps sending events; a second swipe is not looked for before this. */
const REARM_MS = 250;

/** The parts of a `WheelEvent` the tracker reads. */
export type SwipeWheel = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "shiftKey" | "timeStamp" | "target"
>;

export type SwipeHost = {
  /** Whether a gesture starting now may step that way: there is history and nothing blocks it. */
  canStep(direction: SwipeDirection, target: EventTarget | null): boolean;
  /** How far the gesture is, 0 to 1, while it is being made. */
  onProgress(direction: SwipeDirection, progress: number): void;
  /** The gesture ended; `onCommit` was called just before when it went far enough. */
  onEnd(): void;
  onCommit(direction: SwipeDirection): void;
};

type Phase =
  | { kind: "idle" }
  | { kind: "deciding"; x: number; y: number; allowed: Record<SwipeDirection, boolean> }
  | { kind: "tracking"; direction: SwipeDirection; x: number }
  /** A scroll, or a swipe with nowhere to go: the rest of the gesture is not ours. */
  | { kind: "ignored" }
  /** Already stepped; what follows is mostly momentum. */
  | { kind: "spent"; direction: SwipeDirection; at: number; peak: number; floor: number };

/** Fingers moving right pull the previous page in, as in a browser; that scrolls left. */
const directionOf = (deltaX: number): SwipeDirection => (deltaX < 0 ? "back" : "forward");

export function createSwipeTracker(host: SwipeHost) {
  let phase: Phase = { kind: "idle" };
  let lastAt = Number.NEGATIVE_INFINITY;
  let quiet: ReturnType<typeof setTimeout> | undefined;

  const reset = () => {
    clearTimeout(quiet);
    if (phase.kind === "tracking") host.onEnd();
    phase = { kind: "idle" };
  };

  /** Momentum only fades and never turns round, so a fresh push is a new pair of fingers. */
  const isNewSwipe = (spent: Phase & { kind: "spent" }, event: SwipeWheel) => {
    if (event.timeStamp - spent.at < REARM_MS || event.deltaX === 0) return false;
    if (directionOf(event.deltaX) !== spent.direction) return true;
    const speed = Math.abs(event.deltaX);
    return spent.floor < spent.peak / 3 && speed > spent.floor * 2 + 6;
  };

  const track = (direction: SwipeDirection, x: number, at: number) => {
    const travelled = direction === "back" ? -x : x;
    if (travelled < COMMIT_PX) {
      phase = { kind: "tracking", direction, x };
      host.onProgress(direction, Math.max(travelled, 0) / COMMIT_PX);
      return;
    }
    phase = { kind: "spent", direction, at, peak: 0, floor: 0 };
    host.onCommit(direction);
    host.onEnd();
  };

  return {
    wheel(event: SwipeWheel) {
      // Ctrl is a pinch, Shift is a mouse wheel turned sideways, and lines or pages are a mouse.
      if (event.ctrlKey || event.shiftKey || event.deltaMode !== 0) return;
      if (event.timeStamp - lastAt > QUIET_MS) reset();
      lastAt = event.timeStamp;
      clearTimeout(quiet);
      quiet = setTimeout(reset, QUIET_MS);

      if (phase.kind === "spent") {
        if (!isNewSwipe(phase, event)) {
          const speed = Math.abs(event.deltaX);
          if (speed >= phase.peak) phase = { ...phase, peak: speed, floor: speed };
          else phase = { ...phase, floor: Math.min(phase.floor, speed) };
          return;
        }
        phase = { kind: "idle" };
      }
      if (phase.kind === "ignored") return;
      if (phase.kind === "tracking") {
        track(phase.direction, phase.x + event.deltaX, event.timeStamp);
        return;
      }
      // Asked once, on the first event: by the next one a board may have scrolled to its edge.
      const from =
        phase.kind === "deciding"
          ? phase
          : {
              x: 0,
              y: 0,
              allowed: {
                back: host.canStep("back", event.target),
                forward: host.canStep("forward", event.target),
              },
            };
      const x = from.x + event.deltaX;
      const y = from.y + event.deltaY;
      if (Math.abs(x) + Math.abs(y) < AXIS_PX) {
        phase = { kind: "deciding", x, y, allowed: from.allowed };
        return;
      }
      const direction = directionOf(x);
      if (Math.abs(x) < Math.abs(y) * AXIS_RATIO || !from.allowed[direction]) {
        phase = { kind: "ignored" };
        return;
      }
      track(direction, x, event.timeStamp);
    },
    /** Drops the gesture in progress. */
    cancel: reset,
  };
}

/**
 * Whether something under the pointer takes the swipe first: a board, a code block or a table that
 * can still scroll that way, or one that asks to keep its overscroll to itself.
 */
export function scrollsSideways(target: EventTarget | null, direction: SwipeDirection): boolean {
  let element = target instanceof Element ? target : null;
  for (; element !== null; element = element.parentElement) {
    const room = element.scrollWidth - element.clientWidth;
    if (room <= 1) continue;
    const style = getComputedStyle(element);
    if (style.overflowX !== "auto" && style.overflowX !== "scroll") continue;
    const left = direction === "back" ? element.scrollLeft : room - element.scrollLeft;
    if (left > 1) return true;
    const overscroll = style.overscrollBehaviorX;
    if (overscroll === "contain" || overscroll === "none") return true;
  }
  return false;
}
