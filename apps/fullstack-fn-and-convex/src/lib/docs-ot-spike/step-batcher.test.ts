import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStepBatcher, DOCS_OT_BATCH } from "./step-batcher";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(flushMs = 0) {
  const flushes: number[] = [];
  const batcher = createStepBatcher({
    ...DOCS_OT_BATCH,
    flush: async () => {
      flushes.push(Date.now());
      if (flushMs > 0) await new Promise((resolve) => setTimeout(resolve, flushMs));
    },
  });
  return { batcher, flushes };
}

describe("createStepBatcher (400 ms trailing debounce, 1,000 ms maxWait)", () => {
  it("flushes 400 ms after the last change when the typist pauses", async () => {
    const { batcher, flushes } = setup();
    const start = Date.now();
    batcher.notify();
    await vi.advanceTimersByTimeAsync(399);
    expect(flushes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(flushes).toEqual([start + 400]);
  });

  it("flushes every 1,000 ms for a typist who never pauses 400 ms (60 WPM = a key every 200 ms)", async () => {
    const { batcher, flushes } = setup();
    for (let i = 0; i < 25; i += 1) {
      batcher.notify();
      await vi.advanceTimersByTimeAsync(200);
    }
    // 25 keys over 5 s: one flush per second (the last window ends with the typist's pause).
    expect(flushes.length).toBe(5);
    const gaps = flushes.slice(1).map((t, i) => t - flushes[i]!);
    expect(gaps.every((gap) => gap >= 1_000 && gap <= 1_200)).toBe(true);
  });

  it("never runs two flushes at once and starts a new window after a slow one", async () => {
    const { batcher, flushes } = setup(1_500);
    batcher.notify();
    await vi.advanceTimersByTimeAsync(400); // first flush starts
    batcher.notify(); // arrives while it is in flight
    await vi.advanceTimersByTimeAsync(1_000);
    expect(flushes.length).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(flushes.length).toBe(2);
  });

  it("flushNow sends what is pending at once and resolves when idle", async () => {
    const { batcher, flushes } = setup(50);
    batcher.notify();
    const done = batcher.flushNow();
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(flushes.length).toBe(1);
    expect(batcher.pending).toBe(false);
  });

  it("cancel drops pending work", async () => {
    const { batcher, flushes } = setup();
    batcher.notify();
    batcher.cancel();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(flushes).toEqual([]);
  });
});
