import { describe, expect, it, vi } from "vitest";
import { createTabDirtyRegistry, type DirtyEntry } from "../tab-dirty-registry";

const entry = (dirty: boolean, result: "clean" | "saved" | "blocked" = "saved"): DirtyEntry => ({
  isDirty: () => dirty,
  flush: vi.fn(async () => result),
});

describe("TabDirtyRegistry", () => {
  it("is clean with no editor registered, and flushes to clean", async () => {
    const registry = createTabDirtyRegistry();
    expect(registry.isDirty()).toBe(false);
    await expect(registry.flushAll()).resolves.toBe("clean");
  });

  it("is dirty while any registered editor is, and clean again once it unregisters", () => {
    const registry = createTabDirtyRegistry();
    const off = registry.register(entry(true));
    expect(registry.isDirty()).toBe(true);
    off();
    expect(registry.isDirty()).toBe(false);
  });

  it("tells subscribers when an editor registers, changes or leaves", () => {
    const registry = createTabDirtyRegistry();
    const listener = vi.fn();
    const stop = registry.subscribe(listener);
    const off = registry.register(entry(false));
    registry.notify();
    off();
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    registry.notify();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("flushes every editor and reports the worst outcome", async () => {
    const registry = createTabDirtyRegistry();
    const saved = entry(true, "saved");
    const blocked = entry(true, "blocked");
    registry.register(saved);
    await expect(registry.flushAll()).resolves.toBe("saved");
    registry.register(blocked);
    await expect(registry.flushAll()).resolves.toBe("blocked");
    expect(saved.flush).toHaveBeenCalledTimes(2);
  });

  it("treats a flush that throws as blocked, so text is never dropped", async () => {
    const registry = createTabDirtyRegistry();
    registry.register({
      isDirty: () => true,
      flush: async () => {
        throw new Error("boom");
      },
    });
    await expect(registry.flushAll()).resolves.toBe("blocked");
  });

  it("treats a flush that throws before it returns a promise as blocked too", async () => {
    const registry = createTabDirtyRegistry();
    registry.register({
      isDirty: () => true,
      flush: () => {
        throw new Error("sync boom");
      },
    });
    registry.register(entry(true, "saved"));
    await expect(registry.flushAll()).resolves.toBe("blocked");
  });
});
