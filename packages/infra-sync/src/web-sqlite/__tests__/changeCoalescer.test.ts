import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangeCoalescer } from "../change-coalescer";

describe("ChangeCoalescer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("emits each table once per batch", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const coalescer = new ChangeCoalescer(flush);
    coalescer.add(["issues", "$outbox"]);
    coalescer.add(["issues"]);
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(16);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(new Set(flush.mock.calls[0]?.[0])).toEqual(new Set(["issues", "$outbox"]));
  });

  it("does not wait for animation frames: a background tab never gets them", () => {
    vi.useFakeTimers();
    // A hidden tab: the browser never runs this callback.
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const flush = vi.fn();
    new ChangeCoalescer(flush).add(["issues"]);
    vi.advanceTimersByTime(16);
    expect(flush).toHaveBeenCalledWith(["issues"]);
  });

  it("drops what is pending on dispose", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const coalescer = new ChangeCoalescer(flush);
    coalescer.add(["issues"]);
    coalescer.dispose();
    vi.advanceTimersByTime(100);
    expect(flush).not.toHaveBeenCalled();
  });
});
