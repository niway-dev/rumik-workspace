import { createContext, useContext, useSyncExternalStore } from "react";
import { applyColorScheme } from "@rumik/web-ui";

import {
  SYSTEM_DARK_QUERY,
  isDarkPreference,
  parseThemePreference,
  readThemeCookie,
  themeCookie,
  type ThemePreference,
} from "./preference";

/*
 * The browser side of the theme choice: the cookie is the value, the listeners are this tab, and a
 * BroadcastChannel tells the other tabs that it changed.
 */

const CHANNEL = "rumik-theme";

const listeners = new Set<() => void>();

/** A choice the browser refused to store (cookies blocked), kept for this page only. */
let unsaved: ThemePreference | null = null;

export function readThemePreference(): ThemePreference {
  return unsaved ?? parseThemePreference(readThemeCookie(document.cookie));
}

function writeCookie(preference: ThemePreference): void {
  document.cookie = themeCookie(preference, window.location.protocol === "https:");
}

/** Safari keeps a cookie a script wrote for 7 days, so every visit renews a stored choice. */
export function renewThemeCookie(): void {
  const stored = readThemeCookie(document.cookie);
  if (stored !== null) writeCookie(parseThemePreference(stored));
}

function systemPrefersDark(): boolean {
  return window.matchMedia?.(SYSTEM_DARK_QUERY).matches ?? true;
}

/** Puts the scheme the stored choice resolves to on the document. */
export function applyThemePreference(): void {
  applyColorScheme(isDarkPreference(readThemePreference(), systemPrefersDark()));
}

export function setThemePreference(preference: ThemePreference): void {
  writeCookie(preference);
  unsaved = readThemeCookie(document.cookie) === preference ? null : preference;
  applyThemePreference();
  for (const listener of listeners) listener();
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(preference);
    channel.close();
  }
}

/** Calls the listener when the choice changes, here or in another tab, or the OS scheme does. */
export function subscribeTheme(listener: () => void): () => void {
  const query = window.matchMedia?.(SYSTEM_DARK_QUERY);
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  if (channel !== null) channel.onmessage = () => listener();
  query?.addEventListener("change", listener);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    query?.removeEventListener("change", listener);
    channel?.close();
  };
}

/** What the server rendered with, so hydration starts from the same value. */
const ServerThemeContext = createContext<ThemePreference>("dark");
export const ServerThemeProvider = ServerThemeContext.Provider;

export function useThemePreference(): ThemePreference {
  const server = useContext(ServerThemeContext);
  return useSyncExternalStore(subscribeTheme, readThemePreference, () => server);
}

/** Whether the page is drawn dark now; `system` is taken as dark until the browser answers. */
export function useIsDark(): boolean {
  const server = useContext(ServerThemeContext);
  return useSyncExternalStore(
    subscribeTheme,
    () => isDarkPreference(readThemePreference(), systemPrefersDark()),
    () => isDarkPreference(server, true),
  );
}
