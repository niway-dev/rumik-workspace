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
 * This deployment's own site origin (`CONVEX_SITE_URL`, built into Convex), where the desktop's
 * sign-in bridge (`GET /auth/desktop/callback`) lives. Better Auth's cross-domain plugin issues the
 * one-time token only for a redirect to an exact `http(s)` entry of `trustedOrigins`, so the
 * desktop names the bridge as `callbackURL` and this origin must be trusted. `null` when the
 * variable is unset or not an http(s) origin.
 */
export function desktopBridgeOrigin(env: { CONVEX_SITE_URL?: string | undefined }): string | null {
  const raw = env.CONVEX_SITE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}
