import "./assets/base.css";
import "./app/v5.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { createTauriDesktopApi } from "./api/tauri-desktop-api";
import { App } from "./app/app";
import { I18nRoot } from "./app/i18n-root";
import { SettingsProvider } from "./app/settings-context";
import { ThemeEffect } from "./app/theme";
import { authClient } from "./lib/auth-client";
import { convexClient } from "./lib/convex";

/**
 * Settings are read before the first paint: the persisted locale and theme decide
 * what the very first render looks like, so fetching them afterwards would show a
 * flash of the wrong language and palette.
 */
async function bootstrap(): Promise<void> {
  window.api = createTauriDesktopApi();
  const settings = await window.api.settings.get();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <SettingsProvider initialSettings={settings}>
        <ThemeEffect />
        <I18nRoot>
          <ConvexBetterAuthProvider client={convexClient} authClient={authClient}>
            <App />
          </ConvexBetterAuthProvider>
        </I18nRoot>
      </SettingsProvider>
    </StrictMode>,
  );
}

void bootstrap();
