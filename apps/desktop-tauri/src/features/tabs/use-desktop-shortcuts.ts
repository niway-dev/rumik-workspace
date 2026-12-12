import { useEffect, useRef } from "react";
import { useDesktopTabs, type DesktopTabsApi } from "./desktop-tabs-provider";
import { hideMainWindow, isMac, onCloseTabRequested } from "./native-window";
import { isModalOpen, shortcutFor, type Shortcut } from "./shortcuts";
import { isAtTabCap } from "./tabs-reducer";
import { createTabId } from "./tabs-storage";
import { useFocusAfterClose, useNewTabTeam, type FocusAfterClose } from "./use-tab-helpers";
import { useWindowChrome } from "./window-chrome";
import type { MutableRefObject } from "react";

type Context = {
  tabs: DesktopTabsApi;
  newTabTeam: string | null;
  afterClose: MutableRefObject<FocusAfterClose>;
};

/** Hides the window to the tray, once the dirty guard lets go of the description being edited. */
function hideToTray({ tabs }: Context) {
  tabs.runGuarded(() => {
    void hideMainWindow().catch((error: unknown) => {
      console.error("could not hide the window to the tray", error);
    });
  });
}

/**
 * `Cmd/Ctrl+W`. Closes the active tab when it is unpinned and not the only one; hides the window
 * to the tray when there is nothing left to close (the only tab, or only pinned tabs); never
 * closes a pinned tab, nor hides while there is an unpinned tab to look at.
 */
function closeActiveTab(context: Context) {
  const { tabs, afterClose } = context;
  const { state, active } = tabs;
  if (state === null || active === null) return;
  const tab = active.tab;
  if (tab.pinned) {
    if (!state.tabs.some((other) => !other.pinned)) hideToTray(context);
    return;
  }
  if (state.tabs.length === 1) {
    hideToTray(context);
    return;
  }
  const index = state.tabs.indexOf(tab);
  const neighbor = state.tabs[index - 1] ?? state.tabs[index + 1];
  afterClose.current = neighbor === undefined ? null : { closed: tab.id, next: neighbor.id };
  tabs.dispatch({ type: "close", tabId: tab.id, now: Date.now() });
}

function perform(shortcut: Shortcut, context: Context) {
  const { tabs, newTabTeam } = context;
  const { state, active, dispatch } = tabs;
  if (state === null || active === null) return;
  const go = (tabId: string | undefined) => {
    if (tabId !== undefined) dispatch({ type: "activate", tabId });
  };
  switch (shortcut.type) {
    case "new-tab": {
      if (isAtTabCap(state)) {
        // The cap refuses the tab; the search the member wanted is the one in front of them.
        if (active.location.kind === "team-issues") tabs.requestSearchFocus(active.tab.id);
        return;
      }
      if (newTabTeam === null) return;
      const id = createTabId();
      tabs.requestSearchFocus(id);
      dispatch({
        type: "new-tab",
        location: { kind: "team-issues", teamId: newTabTeam, layout: "list", peekIssueId: null },
        id,
      });
      return;
    }
    case "reopen":
      dispatch({ type: "reopen", id: createTabId() });
      return;
    case "close":
      closeActiveTab(context);
      return;
    case "switch":
      go(state.tabs[shortcut.index]?.id);
      return;
    case "switch-last":
      go(state.tabs[state.tabs.length - 1]?.id);
      return;
    case "step": {
      const from = state.tabs.indexOf(active.tab);
      go(state.tabs[(from + shortcut.by + state.tabs.length) % state.tabs.length]?.id);
      return;
    }
    case "history":
      dispatch({ type: shortcut.by < 0 ? "back" : "forward" });
      return;
    case "settings":
      dispatch({ type: "go", location: { kind: "settings" }, id: createTabId() });
      return;
  }
}

/**
 * The desktop tab shortcuts. Every one goes through the tab provider (`dispatch` / `runGuarded`),
 * so the dirty-description guard applies, and none runs while a dialog is open: switching or
 * closing would unmount the screen that owns the dialog and drop what was typed in it.
 *
 * `Cmd+W` on macOS is the native menu's `Close Tab` (Rust emits `CloseTabRequested` only for a
 * visible, focused window); the webview binds `Ctrl+W` only off macOS, so a press never closes two
 * tabs.
 */
export function useDesktopShortcuts() {
  const tabs = useDesktopTabs();
  const newTabTeam = useNewTabTeam();
  const afterClose = useFocusAfterClose();
  const latest = useRef<Context>({ tabs, newTabTeam, afterClose });
  latest.current = { tabs, newTabTeam, afterClose };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const shortcut = shortcutFor(event, isMac());
      if (shortcut === null || latest.current.tabs.state === null) return;
      // Claimed even while a dialog is open: the webview's own Alt+arrow history must not run.
      event.preventDefault();
      if (!isModalOpen(document)) perform(shortcut, latest.current);
    };
    window.addEventListener("keydown", onKeyDown);
    const stopListening = onCloseTabRequested(() => {
      if (latest.current.tabs.state === null || isModalOpen(document)) return;
      closeActiveTab(latest.current);
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stopListening();
    };
  }, []);
}

/**
 * `Cmd/Ctrl+,` while no tab bar is there (signed out, the splash, the picker): the strip's own
 * Settings button is the only entry, and the chord toggles it. Signed in, the shell's shortcuts
 * open Settings as a tab instead.
 */
export function useChromeSettingsShortcut() {
  const chrome = useWindowChrome();
  const latest = useRef(chrome);
  latest.current = chrome;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (event.defaultPrevented || current === null || current.tabBarPresent) return;
      if (shortcutFor(event, isMac())?.type !== "settings") return;
      event.preventDefault();
      if (!isModalOpen(document)) current.toggleSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
