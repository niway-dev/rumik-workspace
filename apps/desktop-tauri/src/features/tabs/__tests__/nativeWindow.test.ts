import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { onFullscreenChange } from "../native-window";

type Reply = { value: boolean; delayMs: number };
const replies: Reply[] = [];

beforeEach(() => {
  (globalThis as unknown as { isTauri: boolean }).isTauri = true;
  mockWindows("main");
  mockIPC(
    (cmd) => {
      if (cmd !== "plugin:window|is_fullscreen") return undefined;
      const next = replies.shift() ?? { value: false, delayMs: 0 };
      return new Promise((resolve) => setTimeout(() => resolve(next.value), next.delayMs));
    },
    { shouldMockEvents: true },
  );
});
afterEach(() => {
  clearMocks();
  replies.length = 0;
  delete (globalThis as unknown as { isTauri?: boolean }).isTauri;
  vi.useRealTimers();
});

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

describe("onFullscreenChange", () => {
  it("reports the state at start and after a resize", async () => {
    const seen: boolean[] = [];
    replies.push({ value: false, delayMs: 0 }, { value: true, delayMs: 0 });
    const stop = onFullscreenChange((fullscreen) => seen.push(fullscreen));
    await settle();
    await emit("tauri://resize", { width: 1, height: 1 });
    await settle();
    expect(seen).toEqual([false, true]);
    stop();
  });

  it("lets only the newest read report, so a slow older one cannot restore a stale value", async () => {
    const seen: boolean[] = [];
    // The first read (start) answers late with `false`; the resize read answers at once with `true`.
    replies.push({ value: false, delayMs: 40 }, { value: true, delayMs: 0 });
    const stop = onFullscreenChange((fullscreen) => seen.push(fullscreen));
    await settle(5);
    await emit("tauri://resize", { width: 1, height: 1 });
    await settle(80);
    expect(seen).toEqual([true]);
    stop();
  });

  it("stops reporting once stopped", async () => {
    const seen: boolean[] = [];
    const stop = onFullscreenChange((fullscreen) => seen.push(fullscreen));
    stop();
    await emit("tauri://resize", { width: 1, height: 1 });
    await settle();
    expect(seen).toEqual([]);
  });

  it("does nothing outside a Tauri window", () => {
    delete (globalThis as unknown as { isTauri?: boolean }).isTauri;
    const listener = vi.fn();
    onFullscreenChange(listener)();
    expect(listener).not.toHaveBeenCalled();
  });
});
