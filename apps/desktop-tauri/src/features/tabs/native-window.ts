import { isTauri } from "@tauri-apps/api/core";
import { commands, events } from "@/bindings";

/**
 * The window functions the tab shortcuts need from the Rust core, kept in one module so a test can
 * replace it. Outside a Tauri window (a component test, a plain browser) they do nothing.
 */

/** macOS has the native `Cmd+W` menu item; Windows and Linux have the webview's `Ctrl+W`. */
export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** Hides the main window to the tray, which stays alive: what the close button does. */
export async function hideMainWindow(): Promise<void> {
  if (!isTauri()) return;
  await commands.hideMainWindow();
}

/**
 * The macOS menu's `Close Tab` (`Cmd+W`). Rust emits it only while the window is visible and
 * focused. Returns the function that stops listening.
 */
export function onCloseTabRequested(listener: () => void): () => void {
  if (!isTauri()) return () => {};
  // A stop that arrives before the listener is registered must still win.
  let live = true;
  const unlisten = events.closeTabRequested.listen(() => {
    if (live) listener();
  });
  return () => {
    live = false;
    void unlisten.then(
      (stop) => stop(),
      () => {},
    );
  };
}
