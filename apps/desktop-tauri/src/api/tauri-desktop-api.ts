import { commands, events } from "../bindings";
import type { DesktopApi } from "./types";

/**
 * Composition root of the renderer's `window.api`: the settings commands and the
 * settings-changed event of the Rust core. The synced data (issues, teams) does not go
 * through here; it comes from the replica and the sync engine.
 */
export function createTauriDesktopApi(): DesktopApi {
  return {
    settings: {
      get: () => commands.settingsGet(),
      setLocale: (locale) => commands.settingsSetLocale(locale),
      setTheme: (theme) => commands.settingsSetTheme(theme),
      onChanged: (listener) => {
        const unlisten = events.settingsChanged.listen((event) => listener(event.payload));
        return () => void unlisten.then((stop) => stop());
      },
    },
  };
}
