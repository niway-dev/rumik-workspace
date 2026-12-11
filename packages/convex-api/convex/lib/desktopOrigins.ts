/**
 * The origins the Tauri webview reports: macOS and Linux use `tauri://localhost`, Windows uses
 * `http://tauri.localhost`, and `tauri dev` serves the renderer from `http://localhost:1420`.
 * They are trusted next to `SITE_URL` so the desktop can sign in through the cross-domain plugin.
 */
export const DESKTOP_ORIGINS = [
  "tauri://localhost",
  "http://tauri.localhost",
  "http://localhost:1420",
] as const;
