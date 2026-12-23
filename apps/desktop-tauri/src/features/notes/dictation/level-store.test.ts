import { describe, expect, it, vi } from "vitest";
import { LevelStore, NO_LEVELS } from "./level-store";

describe("LevelStore", () => {
  it("clamps readings, notifies on a change only and resets to silence", () => {
    const store = new LevelStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.getSnapshot()).toBe(NO_LEVELS);

    store.set({ me: 1.4, them: -2 });
    expect(store.getSnapshot()).toEqual({ me: 1, them: 0 });
    expect(listener).toHaveBeenCalledTimes(1);

    const before = store.getSnapshot();
    store.set({ me: 1, them: 0 });
    expect(store.getSnapshot()).toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);

    store.reset();
    expect(store.getSnapshot()).toBe(NO_LEVELS);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps a closed source null", () => {
    const store = new LevelStore();
    store.set({ me: null, them: 0.5 });
    expect(store.getSnapshot()).toEqual({ me: null, them: 0.5 });
  });
});
