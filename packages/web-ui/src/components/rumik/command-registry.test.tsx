import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CommandRegistryProvider,
  PENDING_MS,
  createCommandRegistry,
  isCreateIssueKey,
  isNewMenuKey,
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
    registry.request("open-command-menu");
    clock += PENDING_MS + 1;
    const handler = vi.fn();
    registry.register("open-command-menu", handler);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps commands apart", () => {
    const registry = createCommandRegistry();
    const docs = vi.fn();
    registry.register("open-command-menu", docs);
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

describe("isCreateIssueKey and isNewMenuKey", () => {
  const press = (
    matcher: (event: KeyboardEvent) => boolean,
    init: KeyboardEventInit,
    target: Element = document.body,
  ) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    let result = false;
    target.addEventListener("keydown", (e) => (result = matcher(e as KeyboardEvent)), {
      once: true,
    });
    target.dispatchEvent(event);
    return result;
  };
  const pressC = (init: KeyboardEventInit, target?: Element) =>
    press(isCreateIssueKey, init, target);
  const pressN = (init: KeyboardEventInit, target?: Element) => press(isNewMenuKey, init, target);
  const mount = (html: string) => {
    document.body.innerHTML = html;
    return document.body.firstElementChild!;
  };

  it("are plain C and N outside fields, menus and dialogs", () => {
    document.body.innerHTML = "";
    expect(pressC({ key: "c" })).toBe(true);
    expect(pressC({ key: "C", shiftKey: true })).toBe(true);
    expect(pressN({ key: "n" })).toBe(true);
    expect(pressN({ key: "N", shiftKey: true })).toBe(true);
  });

  it("are not a chord, a held key's repeat or another key", () => {
    document.body.innerHTML = "";
    for (const key of ["c", "n"]) {
      const check = key === "c" ? pressC : pressN;
      expect(check({ key, metaKey: true })).toBe(false);
      expect(check({ key, ctrlKey: true })).toBe(false);
      expect(check({ key, altKey: true })).toBe(false);
      expect(check({ key, repeat: true })).toBe(false);
      expect(check({ key: "x" })).toBe(false);
    }
    expect(pressC({ key: "n" })).toBe(false);
    expect(pressN({ key: "c" })).toBe(false);
  });

  it("are not a letter typed in a field or an editor", () => {
    for (const key of ["c", "n"]) {
      const check = key === "c" ? pressC : pressN;
      expect(check({ key }, mount("<input />"))).toBe(false);
      expect(check({ key }, mount("<textarea></textarea>"))).toBe(false);
      expect(
        check({ key }, mount('<div contenteditable="true"><p>x</p></div>').firstElementChild!),
      ).toBe(false);
    }
  });

  it("are not a key pressed in a menu or while a dialog is open", () => {
    for (const key of ["c", "n"]) {
      const check = key === "c" ? pressC : pressN;
      expect(
        check({ key }, mount('<div role="menu"><button>x</button></div>').firstElementChild!),
      ).toBe(false);
      mount('<div role="dialog"></div>');
      expect(check({ key })).toBe(false);
      mount('<div role="alertdialog"></div>');
      expect(check({ key })).toBe(false);
    }
    document.body.innerHTML = "";
  });
});

describe("a handler that does not take pending requests", () => {
  it("drops a request left for another screen instead of running it", () => {
    const registry = createCommandRegistry();
    registry.request("new-issue");
    const handler = vi.fn();
    registry.register("new-issue", handler, { runPending: false });
    registry.register("new-issue", handler);
    expect(handler).not.toHaveBeenCalled();
  });
});
