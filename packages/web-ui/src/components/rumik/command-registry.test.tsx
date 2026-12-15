import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CommandRegistryProvider,
  PENDING_MS,
  createCommandRegistry,
  useCommandHandler,
  useCommandRegistry,
  type CommandRegistry,
} from "./command-registry";

describe("createCommandRegistry", () => {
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
