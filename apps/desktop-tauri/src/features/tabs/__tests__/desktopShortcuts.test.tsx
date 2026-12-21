import { setCapturingShortcut } from "@/lib/shortcut-capture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { PROFILE, ROWS, renderShell, row, seedStore } from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "../desktop-location";
import { openTabsProfile } from "../tabs-storage";

const native = vi.hoisted(() => ({
  mac: false,
  hide: vi.fn(async () => {}),
  closeListeners: new Set<() => void>(),
}));
vi.mock("../native-window", () => ({
  isMac: () => native.mac,
  onFullscreenChange: () => () => {},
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

describe("Cmd/Ctrl+Shift+N", () => {
  it("creates a note from another screen and opens it in Notes", async () => {
    const shell = await renderShell({
      store: await seedStore({
        scopes: ["ws", "team:t1", "team:t2", "user:m1"],
        rows: [...ROWS, row("memberPrefs", "m1", "user:m1", { memberId: "m1" })],
      }),
    });
    await screen.findByRole("heading", { name: "Engineering" });
    press({ key: "N", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(shell.tabs().active!.location).toMatchObject({
        kind: "notes",
        noteId: expect.any(String),
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(shell.engine.write)).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
  });
});

describe("Cmd/Ctrl+T and Cmd/Ctrl+Shift+T", () => {
  it("opens a Home tab", async () => {
    const shell = await ready();
    const first = activeId(shell);
    const event = ctrl("t");
    expect(event.defaultPrevented).toBe(true);
    expect(tabIds(shell)).toHaveLength(2);
    expect(activeId(shell)).not.toBe(first);
    expect(shell.tabs().active!.location).toEqual({ kind: "home" });
  });

  it("opens the new tab on Home when the active tab is Settings", async () => {
    const shell = await ready();
    await send(shell, { type: "go", location: { kind: "settings" }, id: "s" });
    ctrl("t");
    expect(shell.tabs().active!.location).toEqual({ kind: "home" });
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

describe("Cmd/Ctrl+W", () => {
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

  it("holds the hide behind the dirty guard until the member discards the text", async () => {
    const shell = await ready();
    shell.tabs().dirty.register({ isDirty: () => true, flush: async () => "blocked" });
    await act(async () => {
      ctrl("w");
    });
    expect(native.hide).not.toHaveBeenCalled();
    expect(shell.tabs().pendingLeave).not.toBeNull();
    await act(async () => shell.tabs().pendingLeave!.confirm());
    expect(native.hide).toHaveBeenCalledTimes(1);
  });

  it("hides at once when the text saves, with nothing held", async () => {
    const shell = await ready();
    shell.tabs().dirty.register({ isDirty: () => true, flush: async () => "saved" });
    await act(async () => {
      ctrl("w");
    });
    expect(shell.tabs().pendingLeave).toBeNull();
    expect(native.hide).toHaveBeenCalledTimes(1);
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

describe("with a tab button focused", () => {
  it("lets Alt+arrows walk history instead of moving the tab focus ring", async () => {
    const shell = await renderShell({ chrome: true });
    await screen.findByRole("tablist", { name: "Workspace tabs" });
    await send(shell, { type: "navigate", location: place("t2"), id: "n" });
    const tab = screen.getAllByRole("tab")[0]!;
    tab.focus();
    act(() => {
      fireEvent.keyDown(tab, { key: "ArrowLeft", altKey: true });
    });
    expect(shell.tabs().active!.location).toEqual(place("t1"));
    expect(tab).toHaveFocus();
  });

  it("still moves between tabs with the bare arrows", async () => {
    const shell = await renderShell({ chrome: true });
    await screen.findByRole("tablist", { name: "Workspace tabs" });
    await send(shell, { type: "new-tab", location: place("t2"), id: "b", activate: false });
    const [first, second] = screen.getAllByRole("tab") as [HTMLElement, HTMLElement];
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(second).toHaveFocus();
  });
});

describe("focus after a held keyboard close", () => {
  it("is dropped when the member stays, so a later close elsewhere does not pull focus", async () => {
    const shell = await renderShell({ chrome: true });
    await screen.findByRole("tablist", { name: "Workspace tabs" });
    await send(shell, { type: "new-tab", location: place("t2"), id: "b" });
    const unregister = shell
      .tabs()
      .dirty.register({ isDirty: () => true, flush: async () => "blocked" });
    await act(async () => {
      ctrl("w");
    });
    expect(shell.tabs().pendingLeave).not.toBeNull();
    act(() => shell.tabs().pendingLeave!.cancel());
    unregister();
    // The same tab closes later from somewhere else (a menu, say): focus is nobody's to move.
    (await screen.findByRole("searchbox", { name: "Search issues" })).focus();
    await send(shell, { type: "close", tabId: "b", now: 2 });
    expect(screen.getAllByRole("tab").includes(document.activeElement as HTMLElement)).toBe(false);
  });
});

describe("the search focus request", () => {
  it("is only cleared by the tab that consumed it", async () => {
    const shell = await ready();
    act(() => shell.tabs().requestSearchFocus("later"));
    act(() => shell.tabs().clearSearchFocus("earlier"));
    expect(shell.tabs().searchFocusTabId).toBe("later");
    act(() => shell.tabs().clearSearchFocus("later"));
    expect(shell.tabs().searchFocusTabId).toBeNull();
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

  it("does nothing on CloseTabRequested while Settings records a shortcut", async () => {
    native.mac = true;
    const shell = await ready([{ id: "b", at: place("t2") }]);
    setCapturingShortcut(true);
    try {
      act(() => native.closeListeners.forEach((listener) => listener()));
      expect(tabIds(shell)).toHaveLength(2);
      expect(native.hide).not.toHaveBeenCalled();
    } finally {
      setCapturingShortcut(false);
    }
  });

  it("hides the last tab to the tray on CloseTabRequested", async () => {
    native.mac = true;
    await ready();
    act(() => native.closeListeners.forEach((listener) => listener()));
    expect(native.hide).toHaveBeenCalledTimes(1);
  });

  describe("with the strip's own shortcuts listening too, as in the app", () => {
    const ready2 = async (extra: { id: string; at: DesktopLocation }[] = []) => {
      const shell = await renderShell({ chrome: true, chromeShortcuts: true });
      await screen.findByRole("tab", { name: "Engineering" });
      for (const tab of extra)
        await send(shell, { type: "new-tab", location: tab.at, id: tab.id, activate: false });
      return shell;
    };
    const closeRequested = () => act(() => native.closeListeners.forEach((listener) => listener()));

    it("closes a tab and leaves the window visible when one press reaches both listeners", async () => {
      native.mac = true;
      const shell = await ready2([{ id: "b", at: place("t2") }]);
      expect(native.closeListeners.size).toBe(2);
      closeRequested();
      expect(tabIds(shell)).toHaveLength(1);
      expect(native.hide).not.toHaveBeenCalled();
    });

    it("hides the window exactly once when the last tab is closed", async () => {
      native.mac = true;
      await ready2();
      closeRequested();
      expect(native.hide).toHaveBeenCalledTimes(1);
    });

    it("does nothing while a dialog is open", async () => {
      native.mac = true;
      const shell = await ready2([{ id: "b", at: place("t2") }]);
      const close = openModal();
      closeRequested();
      expect(tabIds(shell)).toHaveLength(2);
      expect(native.hide).not.toHaveBeenCalled();
      close();
    });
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

describe("switching tabs", () => {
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
      () => press({ key: "n", ctrlKey: true, shiftKey: true }),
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

  it("claims a held chord's repeats from the webview without acting on them", async () => {
    const shell = await ready([{ id: "b", at: place("t2") }]);
    const repeat = press({ key: "ArrowLeft", altKey: true, repeat: true });
    expect(repeat.defaultPrevented).toBe(true);
    const held = ctrl("w", { repeat: true });
    expect(held.defaultPrevented).toBe(true);
    expect(tabIds(shell)).toHaveLength(2);
  });

  it("sees a chord a dialog's own key handling stops from bubbling (Alt+arrows inside a dialog)", async () => {
    await ready();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    const input = document.createElement("input");
    dialog.append(input);
    document.body.append(dialog);
    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    dialog.remove();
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
