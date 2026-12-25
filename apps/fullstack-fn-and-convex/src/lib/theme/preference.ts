/**
 * The theme choice of this device, kept in a first-party cookie so the server can render the right
 * one before the first paint. Pure data and string functions: the server, the browser and the
 * before-paint scripts agree on them.
 */
export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const THEME_COOKIE = "rumik-theme";

/** The public pages' own choice before there was one preference; imported once, then removed. */
export const LEGACY_PUBLIC_THEME_KEY = "rumik-public-theme";

export const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function isThemePreference(value: unknown): value is ThemePreference {
  return (THEME_PREFERENCES as readonly unknown[]).includes(value);
}

/** No stored choice, or one that is not a choice, means dark: the web was only ever dark. */
export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return isThemePreference(value) ? value : "dark";
}

/** The raw value of the theme cookie in a `Cookie` header or `document.cookie`, or `null`. */
export function readThemeCookie(cookies: string): string | null {
  for (const part of cookies.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === THEME_COOKIE) return value.join("=");
  }
  return null;
}

/** The `document.cookie` assignment that stores a choice. */
export function themeCookie(preference: ThemePreference, secure: boolean): string {
  return `${THEME_COOKIE}=${preference}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function isDarkPreference(preference: ThemePreference, systemDark: boolean): boolean {
  return preference === "system" ? systemDark : preference === "dark";
}
