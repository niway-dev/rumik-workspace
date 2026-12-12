import type { AppSettings, DesktopApi, ThemePreference } from "@/api/types";
import type { Locale } from "@rumik/i18n";

/**
 * An in-memory stand-in for the Tauri-backed `window.api`.
 *
 * The renderer's only dependency is `window.api`, so faking that one object is
 * enough to test every screen without Tauri, IPC or SQLite.
 */
export function installFakeApi(initial: { settings?: Partial<AppSettings> } = {}): {
  settings: AppSettings;
} {
  const state = {
    settings: { locale: "en", theme: "system", ...initial.settings } as AppSettings,
  };
  const listeners = new Set<(settings: AppSettings) => void>();

  const notify = (): AppSettings => {
    for (const listener of listeners) listener(state.settings);
    return state.settings;
  };

  const api: DesktopApi = {
    settings: {
      get: async () => state.settings,
      setLocale: async (locale: Locale) => {
        state.settings = { ...state.settings, locale };
        return notify();
      },
      setTheme: async (theme: ThemePreference) => {
        state.settings = { ...state.settings, theme };
        return notify();
      },
      onChanged: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };

  window.api = api;
  return state;
}
