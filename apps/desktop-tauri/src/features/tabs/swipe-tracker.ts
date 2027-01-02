// See docs/features/desktop-tauri.md
export type SwipeDirection = "back" | "forward";

export const COMMIT_PX = 200;
export const QUIET_MS = 180;
const AXIS_PX = 12;
const AXIS_RATIO = 2;
const REARM_MS = 250;

export type SwipeWheel = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "shiftKey" | "timeStamp" | "target"
>;

export type SwipeHost = {
  canStep(direction: SwipeDirection, target: EventTarget | null): boolean;
  onProgress(direction: SwipeDirection, progress: number): void;
  onEnd(): void;
  onCommit(direction: SwipeDirection): void;
};

type Phase =
  | { kind: "idle" }
  | { kind: "deciding"; x: number; y: number; allowed: Record<SwipeDirection, boolean> }
  | { kind: "tracking"; direction: SwipeDirection; x: number }
  | { kind: "ignored" }
  | { kind: "spent"; direction: SwipeDirection; at: number; peak: number; floor: number };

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
      // Ask on the first event only, before a board scrolls to its edge: docs/features/desktop-tauri.md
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
    cancel: reset,
  };
}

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
