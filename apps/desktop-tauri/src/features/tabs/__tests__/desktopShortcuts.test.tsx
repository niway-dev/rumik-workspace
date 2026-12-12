import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { PROFILE, renderShell } from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "../desktop-location";
import { openTabsProfile } from "../tabs-storage";

const native = vi.hoisted(() => ({
  mac: false,
  hide: vi.fn(async () => {}),
  closeListeners: new Set<() => void>(),
}));
vi.mock("../native-window", () => ({
  isMac: () => native.mac,
  hideMainWindow: native.hide,
  onCloseTabRequested: (listener: () => void) => {
    native.closeListeners.add(listener);
    return () => native.closeListeners.delete(listener);
  },
}));
vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => <p>settings page</p>,
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  installFakeApi();
  localStorage.clear();
  openTabsProfile(PROFILE);
  native.mac = false;
  native.hide.mockClear();
  native.closeListeners.clear();
});

const place = (teamId: string, peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});
type Shell = Awaited<ReturnType<typeof renderShell>>;

const press = (init: KeyboardEventInit & { key: string }) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
};
const ctrl = (key: string, init: KeyboardEventInit = {}) => press({ key, ctrlKey: true, ...init });
const tabIds = (shell: Shell) => shell.tabs().state!.tabs.map((tab) => tab.id);
const activeId = (shell: Shell) => shell.tabs().state!.activeTabId;
const send = (shell: Shell, action: Parameters<ReturnType<Shell["tabs"]>["dispatch"]>[0]) =>
  act(async () => {
    shell.tabs().dispatch(action);
  });

async function ready(extra: Array<{ id: string; at: DesktopLocation }> = []) {
  const shell = await renderShell();
  await screen.findByRole("heading", { name: "Engineering" });
  for (const tab of extra) {
    await send(shell, { type: "new-tab", location: tab.at, id: tab.id, activate: false });
  }
  return shell;
}

const openModal = () => {
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  return () => dialog.remove();
};

describe("Cmd/Ctrl+T and Cmd/Ctrl+Shift+T (AC5)", () => {
  it("opens a tab on the active team and focuses its search box", async () => {
    const shell = await ready();
    const first = activeId(shell);
    const event = ctrl("t");
    expect(event.defaultPrevented).toBe(true);
    expect(tabIds(shell)).toHaveLength(2);
    expect(activeId(shell)).not.toBe(first);
    expect(shell.tabs().active!.location).toEqual(place("t1"));
    expect(await screen.findByRole("searchbox", { name: "Search issues" })).toHaveFocus();
  });

  it("opens the new tab on a team when the active tab is Settings", async () => {
    const shell = await ready();
    await send(shell, { type: "go", location: { kind: "settings" }, id: "s" });
    ctrl("t");
    expect(shell.tabs().active!.location.kind).toBe("team-issues");
    expect(await screen.findByRole("searchbox", { name: "Search issues" })).toHaveFocus();
  });

  it("focuses the current search box instead when the tab cap refuses a new tab", async () => {
    const shell = await ready();
    for (let i = 0; i < 19; i += 1) {
      await send(shell, { type: "new-tab", location: place("t2"), id: `x${i}`, activate: false });
    }
    expect(tabIds(shell)).toHaveLength(20);
    ctrl("t");
    expect(tabIds(shell)).toHaveLength(20);
    expect(await screen.findByRole("searchbox", { name: "Search issues" })).toHaveFocus();
  });

  it("reopens the last closed tab with Shift", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    await send(shell, { type: "close", tabId: "b", now: 1 });
    expect(tabIds(shell)).toHaveLength(1);
    ctrl("T", { shiftKey: true });
    expect(tabIds(shell)).toHaveLength(2);
    expect(shell.tabs().active!.location).toEqual(place("t2"));
  });
});

describe("Cmd/Ctrl+W (AC6)", () => {
  it("closes the active unpinned tab when there are others", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    const first = activeId(shell);
    ctrl("w");
    expect(tabIds(shell)).toEqual(["b"]);
    expect(first).not.toBe("b");
    expect(native.hide).not.toHaveBeenCalled();
  });

  it("keeps the last tab and hides the window to the tray", async () => {
    const shell = await ready();
    ctrl("w");
    expect(tabIds(shell)).toHaveLength(1);
    expect(native.hide).toHaveBeenCalledTimes(1);
  });

  it("does nothing to a pinned active tab while an unpinned one exists", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    await send(shell, { type: "pin", tabId: activeId(shell) });
    ctrl("w");
    expect(tabIds(shell)).toHaveLength(2);
    expect(native.hide).not.toHaveBeenCalled();
  });

  it("hides to the tray when only pinned tabs exist, keeping them", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    await send(shell, { type: "pin", tabId: "b" });
    await send(shell, { type: "pin", tabId: activeId(shell) });
    ctrl("w");
    expect(tabIds(shell)).toHaveLength(2);
    expect(native.hide).toHaveBeenCalledTimes(1);
  });

  it("holds the hide behind the dirty guard, and hides once the text is saved", async () => {
    const shell = await ready();
    let result: "saved" | "blocked" = "blocked";
    shell.tabs().dirty.register({ isDirty: () => true, flush: async () => result });
    await act(async () => {
      ctrl("w");
    });
    expect(native.hide).not.toHaveBeenCalled();
    expect(shell.tabs().pendingLeave).not.toBeNull();
    await act(async () => shell.tabs().pendingLeave!.confirm());
    expect(native.hide).toHaveBeenCalledTimes(1);
    result = "saved";
  });

  it("moves focus to the neighbouring tab after a keyboard close", async () => {
    const shell = await renderShell({ chrome: true });
    await screen.findByRole("tablist", { name: "Workspace tabs" });
    await send(shell, { type: "new-tab", location: place("t2"), id: "b" });
    ctrl("w");
    const remaining = await screen.findAllByRole("tab");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toHaveFocus();
  });
});

describe("macOS Cmd+W comes from the native menu, not the keydown", () => {
  it("ignores the keydown on macOS and closes the tab on CloseTabRequested", async () => {
    native.mac = true;
    const shell = await ready([{ id: "b", at: place("t2") }]);
    press({ key: "w", metaKey: true });
    expect(tabIds(shell)).toHaveLength(2);
    expect(native.closeListeners.size).toBe(1);
    act(() => native.closeListeners.forEach((listener) => listener()));
    expect(tabIds(shell)).toEqual(["b"]);
  });

  it("hides the last tab to the tray on CloseTabRequested", async () => {
    native.mac = true;
    await ready();
    act(() => native.closeListeners.forEach((listener) => listener()));
    expect(native.hide).toHaveBeenCalledTimes(1);
  });

  it("does not act on CloseTabRequested while a dialog is open", async () => {
    native.mac = true;
    const shell = await ready([{ id: "b", at: place("t2") }]);
    const close = openModal();
    act(() => native.closeListeners.forEach((listener) => listener()));
    expect(tabIds(shell)).toHaveLength(2);
    close();
  });
});

describe("switching tabs (AC7)", () => {
  it("goes to tab n with 1..8 and to the last tab with 9; a missing tab is a no-op", async () => {
    const shell = await ready([
      { id: "b", at: place("t2") },
      { id: "c", at: place("t2", "i5") },
    ]);
    // New tabs open right after the active one, so `c` sits before `b`.
    const [first, second, last] = tabIds(shell) as [string, string, string];
    ctrl("2");
    expect(activeId(shell)).toBe(second);
    ctrl("9");
    expect(activeId(shell)).toBe(last);
    ctrl("1");
    expect(activeId(shell)).toBe(first);
    ctrl("8");
    expect(activeId(shell)).toBe(first);
  });

  it("cycles with Ctrl+Tab and Ctrl+Shift+Tab, wrapping around", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    const first = tabIds(shell)[0]!;
    ctrl("Tab");
    expect(activeId(shell)).toBe("b");
    ctrl("Tab");
    expect(activeId(shell)).toBe(first);
    ctrl("Tab", { shiftKey: true });
    expect(activeId(shell)).toBe("b");
  });

  it("cycles with Cmd+Opt+arrows on macOS", async () => {
    native.mac = true;
    const shell = await ready([{ id: "b", at: place("t2") }]);
    press({ key: "ArrowRight", metaKey: true, altKey: true });
    expect(activeId(shell)).toBe("b");
    press({ key: "ArrowLeft", metaKey: true, altKey: true });
    expect(activeId(shell)).toBe(tabIds(shell)[0]);
  });

  it("walks the active tab's own history with Alt+arrows and Ctrl+[ ], preventing the webview's", async () => {
    const shell = await ready();
    await send(shell, { type: "navigate", location: place("t2"), id: "n" });
    expect(shell.tabs().active!.location).toEqual(place("t2"));
    const back = press({ key: "ArrowLeft", altKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(shell.tabs().active!.location).toEqual(place("t1"));
    const forward = press({ key: "ArrowRight", altKey: true });
    expect(forward.defaultPrevented).toBe(true);
    expect(shell.tabs().active!.location).toEqual(place("t2"));
    ctrl("[");
    expect(shell.tabs().active!.location).toEqual(place("t1"));
    ctrl("]");
    expect(shell.tabs().active!.location).toEqual(place("t2"));
  });

  it("opens Settings as a tab with Ctrl+,", async () => {
    const shell = await ready();
    ctrl(",");
    expect(shell.tabs().active!.location).toEqual({ kind: "settings" });
    expect(await screen.findByText("settings page")).toBeVisible();
  });

  it("respects a dialog: no shortcut acts while one is open, and all do once it closes", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    const first = activeId(shell);
    const closeModal = openModal();
    for (const run of [
      () => ctrl("t"),
      () => ctrl("T", { shiftKey: true }),
      () => ctrl("w"),
      () => ctrl("2"),
      () => ctrl("Tab"),
      () => press({ key: "ArrowLeft", altKey: true }),
      () => ctrl(","),
    ]) {
      run();
    }
    expect(tabIds(shell)).toHaveLength(2);
    expect(activeId(shell)).toBe(first);
    expect(shell.tabs().active!.location).toEqual(place("t1"));
    expect(native.hide).not.toHaveBeenCalled();
    closeModal();
    ctrl("2");
    expect(activeId(shell)).toBe("b");
  });

  it("still prevents the webview's own Alt+arrow history while a dialog is open", async () => {
    await ready();
    const closeModal = openModal();
    expect(press({ key: "ArrowLeft", altKey: true }).defaultPrevented).toBe(true);
    closeModal();
  });

  it("leaves ordinary typing alone", async () => {
    const shell = await ready();
    const event = press({ key: "t" });
    expect(event.defaultPrevented).toBe(false);
    expect(tabIds(shell)).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: "c", ctrlKey: true });
    expect(tabIds(shell)).toHaveLength(1);
  });
});
