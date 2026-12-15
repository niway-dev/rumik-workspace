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

/**
 * Where the system browser may send the desktop after Google sign-in, for `callbackURL` and
 * `errorCallbackURL` (RFC 8252). A custom scheme is matched by Better Auth on scheme, authority
 * and path, so the pattern pins `rumik://auth/callback`; any other `rumik://` target is refused.
 * Not a CORS origin: no browser sends it as `Origin`.
 */
export const DESKTOP_REDIRECT_URLS = ["rumik://auth/callback"] as const;
