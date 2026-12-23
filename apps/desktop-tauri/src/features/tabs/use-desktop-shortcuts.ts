import { useEffect, useRef } from "react";
import { isCapturingShortcut } from "@/lib/shortcut-capture";
import { useDesktopTabs, type DesktopTabsApi } from "./desktop-tabs-provider";
import { hideMainWindow, isMac, onCloseTabRequested } from "./native-window";
import {
  isCommandMenuOpen,
  isModalOpen,
  otherDialogOpen,
  shortcutFor,
  type Shortcut,
} from "./shortcuts";
import { isAtTabCap } from "./tabs-reducer";
import { createTabId } from "./tabs-storage";
import { useWindowChrome } from "./window-chrome";

/** What the shell does for the shortcuts that are not about tabs. */
export type ShellShortcutActions = {
  openNewMenu: () => void;
  newNote: () => void;
  toggleCommandMenu: () => void;
};

type Context = {
  tabs: DesktopTabsApi;
  actions: ShellShortcutActions | null;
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
  const { tabs } = context;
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
  if (neighbor === undefined) tabs.focusAfterClose.disarm();
  else tabs.focusAfterClose.arm(tab.id, neighbor.id);
  tabs.dispatch({ type: "close", tabId: tab.id, now: Date.now() });
}

function perform(shortcut: Shortcut, context: Context) {
  const { tabs, actions } = context;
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
      dispatch({ type: "new-tab", location: { kind: "home" }, id: createTabId() });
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
    case "new-menu":
      actions?.openNewMenu();
      return;
    case "new-note":
      actions?.newNote();
      return;
    case "command-menu":
      actions?.toggleCommandMenu();
      return;
  }
}

/**
 * One `CloseTabRequested` (macOS `Cmd+W`) reaches every listener, and Tauri gives the event no
 * `defaultPrevented` to share, so two listeners that each decide for themselves can both act for one
 * press: the shell closes a tab while the strip hides the window. A single owner decides instead:
 * while the app's chrome hook is listening, it asks the shell's closer first and hides the window
 * only when no shell took the press, whatever the strip's own state says. The shell listens for
 * itself only when no chrome hook does (a shell rendered without the app around it).
 */
let shellClose: (() => boolean) | null = null;
let chromeListeners = 0;

/**
 * The desktop tab shortcuts. Every one goes through the tab provider (`dispatch` / `runGuarded`),
 * so the dirty-description guard applies, and none runs while a dialog is open: switching or
 * closing would unmount the screen that owns the dialog and drop what was typed in it.
 *
 * `Cmd+W` on macOS is the native menu's `Close Tab` (Rust emits `CloseTabRequested` only for a
 * visible, focused window); the webview binds `Ctrl+W` only off macOS, so a press never closes two
 * tabs.
 */
export function useDesktopShortcuts(actions: ShellShortcutActions | null = null) {
  const tabs = useDesktopTabs();
  const latest = useRef<Context>({ tabs, actions });
  latest.current = { tabs, actions };

  useEffect(() => {
    // True when a shell took the press: it has tab state to act on and no dialog is open.
    const closeFromMenu = () => {
      // Taken and ignored while Settings records a shortcut (`docs/features/notes.md`).
      if (isCapturingShortcut()) return true;
      if (latest.current.tabs.state === null || isModalOpen(document)) return false;
      closeActiveTab(latest.current);
      return true;
    };
    shellClose = closeFromMenu;
    const onKeyDown = (event: KeyboardEvent, phase: "capture" | "bubble") => {
      if (event.defaultPrevented || isCapturingShortcut()) return;
      const shortcut = shortcutFor(event, isMac());
      if (shortcut === null || latest.current.tabs.state === null) return;
      // The command menu waits for the bubble phase, so a focused editor takes the chord first:
      // Cmd/Ctrl+K over a selection or a link is its link dialog.
      if ((shortcut.type === "command-menu") !== (phase === "bubble")) return;
      // Claimed even while a dialog is open, and on a held key's repeats: the webview's own
      // Alt+arrow history must not run.
      event.preventDefault();
      if (event.repeat) return;
      // The command menu is itself a dialog: it toggles shut, and only another dialog blocks it.
      if (shortcut.type === "command-menu") {
        if (!otherDialogOpen(document) || isCommandMenuOpen(document))
          perform(shortcut, latest.current);
        return;
      }
      if (!isModalOpen(document)) perform(shortcut, latest.current);
    };
    // The capture phase: a dialog's own key handling stops some arrows from bubbling, and the
    // webview's history would then run under it.
    const onCapture = (event: KeyboardEvent) => onKeyDown(event, "capture");
    const onBubble = (event: KeyboardEvent) => onKeyDown(event, "bubble");
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble);
    const stopListening = onCloseTabRequested(() => {
      if (chromeListeners === 0) closeFromMenu();
    });
    return () => {
      if (shellClose === closeFromMenu) shellClose = null;
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble);
      stopListening();
    };
  }, []);
}

/**
 * The shortcuts of the screens that have no tab bar (signed out, the splash, the picker, a failure
 * card), where the strip's own Settings button is the only entry:
 * - `Cmd/Ctrl+,` toggles that button's Settings;
 * - macOS `Cmd+W` hides the window to the tray, as the menu's default Close did before `Close Tab`
 *   replaced it. Signed in, the shell's shortcuts take both: Settings opens as a tab, and `Cmd+W`
 *   closes a tab (the shell takes the press first, see `shellClose`).
 */
export function useChromeShortcuts() {
  const chrome = useWindowChrome();
  const latest = useRef(chrome);
  latest.current = chrome;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (
        event.defaultPrevented ||
        isCapturingShortcut() ||
        current === null ||
        current.tabBarPresent
      )
        return;
      if (shortcutFor(event, isMac())?.type !== "settings") return;
      event.preventDefault();
      if (!event.repeat && !isModalOpen(document)) current.toggleSettings();
    };
    window.addEventListener("keydown", onKeyDown, true);
    chromeListeners += 1;
    const stopListening = onCloseTabRequested(() => {
      const current = latest.current;
      if (current === null || isModalOpen(document) || isCapturingShortcut()) return;
      if (shellClose?.()) return;
      // A tab bar without a shell to act (not a state the app reaches) is left alone, as before.
      if (current.tabBarPresent) return;
      void hideMainWindow().catch((error: unknown) => {
        console.error("could not hide the window to the tray", error);
      });
    });
    return () => {
      chromeListeners -= 1;
      window.removeEventListener("keydown", onKeyDown, true);
      stopListening();
    };
  }, []);
}
