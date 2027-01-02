import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMIT_PX,
  QUIET_MS,
  createSwipeTracker,
  scrollsSideways,
  type SwipeDirection,
} from "../swipe-tracker";

const FRAME = 16;

function setup(can: Partial<Record<SwipeDirection, boolean>> = {}) {
  const host = {
    canStep: vi.fn((direction: SwipeDirection) => can[direction] ?? true),
    onProgress: vi.fn(),
    onEnd: vi.fn(),
    onCommit: vi.fn(),
  };
  const tracker = createSwipeTracker(host);
  let now = 0;
  const wheel = (deltaX: number, deltaY = 0, extra: Partial<WheelEvent> = {}) => {
    now += FRAME;
    vi.advanceTimersByTime(FRAME);
    tracker.wheel({
      deltaX,
      deltaY,
      deltaMode: 0,
      ctrlKey: false,
      shiftKey: false,
      target: null,
      timeStamp: now,
      ...extra,
    });
  };
  const pause = (ms: number) => {
    now += ms;
    vi.advanceTimersByTime(ms);
  };
  const steps = () => host.onCommit.mock.calls.map(([direction]) => direction);
  return { host, wheel, pause, steps };
}

const times = (count: number, run: () => void) => {
  for (let n = 0; n < count; n++) run();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createSwipeTracker", () => {
  it("steps back when the fingers move right, and forward when they move left", () => {
    const back = setup();
    times(10, () => back.wheel(-30));
    expect(back.steps()).toEqual(["back"]);
    const forward = setup();
    times(10, () => forward.wheel(30));
    expect(forward.steps()).toEqual(["forward"]);
  });

  it("reports how far it is, and cancels when it stops short", () => {
    const { host, wheel, pause, steps } = setup();
    times(5, () => wheel(-COMMIT_PX / 10));
    expect(host.onProgress).toHaveBeenLastCalledWith("back", 0.5);
    expect(host.onEnd).not.toHaveBeenCalled();
    pause(QUIET_MS);
    expect(host.onEnd).toHaveBeenCalledOnce();
    // The travel is not carried over to the next gesture.
    times(5, () => wheel(-COMMIT_PX / 10));
    expect(steps()).toEqual([]);
  });

  it("lets the fingers take it back before it commits", () => {
    const { host, wheel, steps } = setup();
    times(5, () => wheel(-30));
    times(5, () => wheel(30));
    expect(host.onProgress).toHaveBeenLastCalledWith("back", 0);
    expect(steps()).toEqual([]);
  });

  it("steps once per swipe, however long the momentum lasts", () => {
    const { wheel, steps } = setup();
    for (let speed = 80; speed > 1; speed *= 0.95) wheel(-speed);
    expect(steps()).toEqual(["back"]);
  });

  it("takes a second swipe made before the first one's momentum is over", () => {
    const { wheel, steps } = setup();
    for (let speed = 80; speed > 8; speed *= 0.9) wheel(-speed);
    times(10, () => wheel(-40));
    expect(steps()).toEqual(["back", "back"]);
  });

  it("takes a swipe the other way during the momentum", () => {
    const { wheel, steps } = setup();
    for (let speed = 80; speed > 20; speed *= 0.95) wheel(-speed);
    times(10, () => wheel(40));
    expect(steps()).toEqual(["back", "forward"]);
  });

  it("leaves a vertical or slanted scroll alone, even if it drifts sideways later", () => {
    const { host, wheel, steps } = setup();
    times(3, () => wheel(-8, 10));
    times(20, () => wheel(-40));
    expect(steps()).toEqual([]);
    expect(host.onProgress).not.toHaveBeenCalled();
  });

  it("does nothing where there is no step to take", () => {
    const { host, wheel, steps } = setup({ back: false });
    times(20, () => wheel(-40));
    expect(steps()).toEqual([]);
    expect(host.onProgress).not.toHaveBeenCalled();
  });

  it("asks once per gesture, so a board that reaches its edge does not start a step", () => {
    const { host, wheel, steps } = setup({ back: false });
    wheel(-4);
    host.canStep.mockReturnValue(true);
    times(20, () => wheel(-40));
    expect(steps()).toEqual([]);
  });

  it("ignores a pinch, a sideways mouse wheel and line-based wheels", () => {
    const { wheel, steps } = setup();
    times(10, () => wheel(-40, 0, { ctrlKey: true }));
    times(10, () => wheel(-40, 0, { shiftKey: true }));
    times(10, () => wheel(-40, 0, { deltaMode: 1 }));
    expect(steps()).toEqual([]);
  });
});

describe("scrollsSideways", () => {
  function scroller(style: string, scrollLeft: number) {
    const outer = document.createElement("div");
    outer.style.cssText = style;
    Object.defineProperties(outer, {
      scrollWidth: { value: 500 },
      clientWidth: { value: 300 },
    });
    outer.scrollLeft = scrollLeft;
    const inner = outer.appendChild(document.createElement("span"));
    document.body.append(outer);
    return inner;
  }

  it("is true while the board can still move that way, and false at its edge", () => {
    const start = scroller("overflow-x: auto", 0);
    expect(scrollsSideways(start, "back")).toBe(false);
    expect(scrollsSideways(start, "forward")).toBe(true);
    const end = scroller("overflow-x: auto", 200);
    expect(scrollsSideways(end, "back")).toBe(true);
    expect(scrollsSideways(end, "forward")).toBe(false);
  });

  it("ignores content that is only clipped", () => {
    expect(scrollsSideways(scroller("overflow-x: hidden", 0), "forward")).toBe(false);
  });
});
