import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CommandRegistryProvider,
  PENDING_MS,
  createCommandRegistry,
  isNewIssueKey,
  useCommandHandler,
  useCommandRegistry,
  type CommandRegistry,
} from "./command-registry";

describe("createCommandRegistry", () => {
  it("does not keep a request that waits for nothing", () => {
    const registry = createCommandRegistry();
    expect(registry.request("new-issue", { wait: false })).toBe(false);
    const handler = vi.fn();
    registry.register("new-issue", handler);
    expect(handler).not.toHaveBeenCalled();
  });

  it("runs the newest handler and falls back when it unregisters", () => {
    const registry = createCommandRegistry();
    const older = vi.fn();
    const newer = vi.fn();
    registry.register("new-issue", older);
    const remove = registry.register("new-issue", newer);
    expect(registry.request("new-issue")).toBe(true);
    expect(newer).toHaveBeenCalledTimes(1);
    remove();
    registry.request("new-issue");
    expect(older).toHaveBeenCalledTimes(1);
  });

  it("returns false with no handler and runs the request when one registers soon", () => {
    let clock = 1_000;
    const registry = createCommandRegistry(() => clock);
    expect(registry.request("new-issue")).toBe(false);
    clock += PENDING_MS - 1;
    const handler = vi.fn();
    registry.register("new-issue", handler);
    expect(handler).toHaveBeenCalledTimes(1);
    // The pending request is spent: a later registration does not run it again.
    const second = vi.fn();
    registry.register("new-issue", second);
    expect(second).not.toHaveBeenCalled();
  });

  it("drops a pending request older than the window", () => {
    let clock = 1_000;
    const registry = createCommandRegistry(() => clock);
    registry.request("search-docs");
    clock += PENDING_MS + 1;
    const handler = vi.fn();
    registry.register("search-docs", handler);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps commands apart", () => {
    const registry = createCommandRegistry();
    const docs = vi.fn();
    registry.register("search-docs", docs);
    expect(registry.request("new-issue")).toBe(false);
    expect(docs).not.toHaveBeenCalled();
  });
});

describe("useCommandHandler", () => {
  it("registers while mounted and enabled, with the latest handler", () => {
    let registry: CommandRegistry | null = null;
    const Capture = () => {
      registry = useCommandRegistry();
      return null;
    };
    const Screen = ({ onRun, enabled }: { onRun: () => void; enabled: boolean }) => {
      useCommandHandler("new-issue", onRun, enabled);
      return null;
    };
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = render(
      <CommandRegistryProvider>
        <Capture />
        <Screen onRun={first} enabled />
      </CommandRegistryProvider>,
    );
    rerender(
      <CommandRegistryProvider>
        <Capture />
        <Screen onRun={second} enabled />
      </CommandRegistryProvider>,
    );
    act(() => void registry!.request("new-issue"));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    rerender(
      <CommandRegistryProvider>
        <Capture />
        <Screen onRun={second} enabled={false} />
      </CommandRegistryProvider>,
    );
    expect(registry!.request("new-issue")).toBe(false);
    unmount();
  });

  it("is null outside a provider", () => {
    let registry: CommandRegistry | null | undefined;
    const Capture = () => {
      registry = useCommandRegistry();
      return null;
    };
    render(<Capture />);
    expect(registry).toBeNull();
  });
});

describe("isNewIssueKey", () => {
  const press = (init: KeyboardEventInit, target: Element = document.body) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    let result = false;
    target.addEventListener("keydown", (e) => (result = isNewIssueKey(e as KeyboardEvent)), {
      once: true,
    });
    target.dispatchEvent(event);
    return result;
  };
  const mount = (html: string) => {
    document.body.innerHTML = html;
    return document.body.firstElementChild!;
  };

  it("is a plain C outside fields, menus and dialogs", () => {
    document.body.innerHTML = "";
    expect(press({ key: "c" })).toBe(true);
    expect(press({ key: "C", shiftKey: true })).toBe(true);
  });

  it("is not a chord, a held key's repeat or another key", () => {
    document.body.innerHTML = "";
    expect(press({ key: "c", metaKey: true })).toBe(false);
    expect(press({ key: "c", ctrlKey: true })).toBe(false);
    expect(press({ key: "c", altKey: true })).toBe(false);
    expect(press({ key: "c", repeat: true })).toBe(false);
    expect(press({ key: "x" })).toBe(false);
  });

  it("is not a letter typed in a field or an editor", () => {
    expect(press({ key: "c" }, mount("<input />"))).toBe(false);
    expect(press({ key: "c" }, mount("<textarea></textarea>"))).toBe(false);
    expect(
      press({ key: "c" }, mount('<div contenteditable="true"><p>x</p></div>').firstElementChild!),
    ).toBe(false);
  });

  it("is not a key pressed in a menu or while a dialog is open", () => {
    expect(
      press({ key: "c" }, mount('<div role="menu"><button>x</button></div>').firstElementChild!),
    ).toBe(false);
    mount('<div role="dialog"></div>');
    expect(press({ key: "c" })).toBe(false);
    mount('<div role="alertdialog"></div>');
    expect(press({ key: "c" })).toBe(false);
    document.body.innerHTML = "";
  });
});
