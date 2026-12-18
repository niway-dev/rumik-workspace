export const SITE_URL = "https://rumik.dev";
export const GITHUB_URL = "https://github.com/niway-dev/rumik-workspace";

/**
 * Origin of the authenticated Rumik web application (`apps/fullstack-fn-and-convex`).
 * Points to `http://localhost:3004` during local Astro dev and `https://app.rumik.dev` in production.
 */
export const APP_URL =
  (import.meta.env.PUBLIC_APP_URL as string | undefined) ||
  (import.meta.env.DEV ? "http://localhost:3004" : "https://app.rumik.dev");

export function appHref(path: string, baseUrl = APP_URL): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}
