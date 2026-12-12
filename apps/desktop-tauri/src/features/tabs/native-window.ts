import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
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
  // A failed registration leaves the native menu item consuming `Cmd+W` with nothing listening, so
  // the shortcut would do nothing at all: say so instead of an unhandled rejection.
  unlisten.catch((error: unknown) => {
    console.error("could not listen for the Close Tab menu item", error);
  });
  return () => {
    live = false;
    void unlisten.then(
      (stop) => stop(),
      () => {},
    );
  };
}

/**
 * Reports whether the window is in macOS full screen, now and after every resize (entering or
 * leaving full screen resizes the window). Returns the function that stops listening. Outside a
 * Tauri window it reports nothing, so the caller keeps its windowed default.
 */
export function onFullscreenChange(listener: (fullscreen: boolean) => void): () => void {
  if (!isTauri()) return () => {};
  let live = true;
  // A resize drag fires many events, each starting a read: only the newest read may report, so a
  // slow older one cannot put a stale value back.
  let latest = 0;
  const current = getCurrentWindow();
  const read = () => {
    const mine = ++latest;
    return current.isFullscreen().then(
      (fullscreen) => {
        if (live && mine === latest) listener(fullscreen);
      },
      () => {},
    );
  };
  void read();
  const unlisten = current.onResized(() => void read());
  return () => {
    live = false;
    void unlisten.then(
      (stop) => stop(),
      () => {},
    );
  };
}
