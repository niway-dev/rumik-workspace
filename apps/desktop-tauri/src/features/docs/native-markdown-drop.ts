import { isTauri } from "@tauri-apps/api/core";
import type { NativeDropEvent } from "@rumik/web-ui";
import { commands, events } from "@/bindings";

/**
 * The OS file drop of the Rust core, as the import dialog's `NativeDropEvent`. Rust reads the
 * dropped Markdown files and emits their names and text, so no path reaches the renderer. Outside a
 * Tauri window (a component test, a plain browser) it never fires. Returns the function that stops
 * listening.
 */
export function subscribeMarkdownDrop(handler: (event: NativeDropEvent) => void): () => void {
  if (!isTauri()) return () => {};
  // A stop that arrives before the listener is registered must still win.
  let live = true;
  // Rust reads dropped files only while the import dialog is listening.
  void commands.markdownDropArm(true).catch((error: unknown) => {
    console.error("could not arm the native file drop", error);
  });
  const unlisten = events.markdownDrop.listen(({ payload }) => {
    if (!live) return;
    if (payload.phase === "hover") handler({ type: "hover" });
    else if (payload.phase === "leave") handler({ type: "leave" });
    else
      handler({
        type: "drop",
        files: payload.files,
        ...(payload.x === null || payload.y === null
          ? {}
          : { position: { x: payload.x, y: payload.y } }),
      });
  });
  unlisten.catch((error: unknown) => {
    console.error("could not listen for native file drops", error);
  });
  return () => {
    live = false;
    void commands.markdownDropArm(false).catch(() => {});
    void unlisten.then(
      (stop) => stop(),
      () => {},
    );
  };
}
