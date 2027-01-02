const PACKAGED_DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost"] as const;
const DEV_DESKTOP_ORIGIN = "http://localhost:1420";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackSiteUrl(siteUrl: string | undefined): boolean {
  const raw = siteUrl?.trim();
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * The origins the Tauri webview reports: macOS and Linux use `tauri://localhost`, Windows uses
 * `http://tauri.localhost`, and `tauri dev` serves the renderer from `http://localhost:1420`.
 * When each one is trusted: docs/features/auth.md, Decisions.
 */
export function desktopOrigins(siteUrl: string | undefined): readonly string[] {
  return isLoopbackSiteUrl(siteUrl)
    ? [...PACKAGED_DESKTOP_ORIGINS, DEV_DESKTOP_ORIGIN]
    : [...PACKAGED_DESKTOP_ORIGINS];
}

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

/** The desktop's sign-in bridge, on this deployment's own site (`lib/desktopRoutes.ts`). */
export const DESKTOP_CALLBACK_PATH = "/auth/desktop/callback";

/** True only for the bridge itself: exact origin and exact path, after URL parsing. */
export function isDesktopBridgeUrl(url: string, bridgeOrigin: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === bridgeOrigin && parsed.pathname === DESKTOP_CALLBACK_PATH;
  } catch {
    return false;
  }
}
