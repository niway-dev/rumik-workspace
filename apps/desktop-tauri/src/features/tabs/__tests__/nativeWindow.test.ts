import { afterEach, describe, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({
  listen: vi.fn<(handler: () => void) => Promise<() => void>>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@/bindings", () => ({
  commands: { hideMainWindow: vi.fn(async () => {}) },
  events: { closeTabRequested: { listen: bindings.listen } },
}));

import { onCloseTabRequested } from "../native-window";

afterEach(() => {
  bindings.listen.mockReset();
  vi.restoreAllMocks();
});

describe("onCloseTabRequested", () => {
  it("logs a failed registration instead of leaving an unhandled rejection", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    bindings.listen.mockRejectedValue(new Error("no event plugin"));

    onCloseTabRequested(() => {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", unhandled);

    expect(error).toHaveBeenCalledWith(
      "could not listen for the Close Tab menu item",
      expect.objectContaining({ message: "no event plugin" }),
    );
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("stops delivering once the stop function ran, even before the registration settled", async () => {
    let handler: () => void = () => {};
    const stopListening = vi.fn();
    bindings.listen.mockImplementation(async (next) => {
      handler = next;
      return stopListening;
    });
    const listener = vi.fn();

    const stop = onCloseTabRequested(listener);
    handler();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    handler();
    expect(listener).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(stopListening).toHaveBeenCalledTimes(1);
  });
});
