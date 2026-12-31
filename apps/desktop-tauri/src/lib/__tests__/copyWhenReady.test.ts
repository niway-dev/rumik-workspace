import { afterEach, describe, expect, it, vi } from "vitest";
import { copyWhenReady } from "../copy-when-ready";

const clipboard = (value: object) =>
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });

afterEach(() => vi.unstubAllGlobals());

describe("copyWhenReady", () => {
  it("hands the pending text to the clipboard before it arrives", async () => {
    const items: Record<string, Promise<Blob>>[] = [];
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(data: Record<string, Promise<Blob>>) {
          items.push(data);
        }
      },
    );
    const write = vi.fn(async () => {});
    clipboard({ write });
    let resolve = (_text: string) => {};
    const done = copyWhenReady(new Promise((settle) => (resolve = settle)));
    expect(write).toHaveBeenCalledTimes(1);
    resolve("/a.opus");
    await done;
    expect((await items[0]!["text/plain"]!).size).toBe("/a.opus".length);
  });

  it("writes plain text without ClipboardItem", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    const writeText = vi.fn(async () => {});
    clipboard({ writeText });
    await copyWhenReady(Promise.resolve("/a.opus"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("/a.opus");
  });

  it("falls back to plain text when the clipboard refuses the item", async () => {
    vi.stubGlobal("ClipboardItem", class {});
    const writeText = vi.fn(async () => {});
    clipboard({ write: vi.fn().mockRejectedValue(new Error("refused")), writeText });
    await copyWhenReady(Promise.resolve("/a.opus"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("/a.opus");
  });

  it("leaves no unhandled rejection when the item is refused and the text cannot be read", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor() {
          throw new Error("unsupported");
        }
      },
    );
    clipboard({ writeText: vi.fn(async () => {}) });
    await expect(copyWhenReady(Promise.reject(new Error("gone")))).rejects.toThrow("gone");
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("rejects when the text cannot be read", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    const writeText = vi.fn(async () => {});
    clipboard({ writeText });
    await expect(copyWhenReady(Promise.reject(new Error("gone")))).rejects.toThrow("gone");
    expect(writeText).not.toHaveBeenCalled();
  });
});
