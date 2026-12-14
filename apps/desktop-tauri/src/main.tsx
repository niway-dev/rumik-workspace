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
import { defaultServerAuth, defaultServerProfile } from "./lib/auth-client";
import { convexClient } from "./lib/convex";

/**
 * Settings and the active server profile's secure auth session are loaded before the first paint:
 * locale and theme decide what the first render looks like, and `crossDomainClient` reads its
 * cookie synchronously as soon as `ConvexBetterAuthProvider` mounts.
 */
async function bootstrap(): Promise<void> {
  window.api = createTauriDesktopApi();
  const [settings] = await Promise.all([
    window.api.settings.get(),
    defaultServerAuth.hydrate().catch((error: unknown) => {
      console.error("[bootstrap] failed to hydrate auth session from secure storage", error);
    }),
  ]);

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <SettingsProvider initialSettings={settings}>
        <ThemeEffect />
        <I18nRoot>
          <ConvexBetterAuthProvider client={convexClient} authClient={defaultServerAuth.authClient}>
            <App
              serverProfile={defaultServerProfile}
              authClient={defaultServerAuth.authClient}
              convexClient={convexClient}
              sessionStore={defaultServerAuth.sessionStore}
              onClearSession={defaultServerAuth.clearSession}
            />
          </ConvexBetterAuthProvider>
        </I18nRoot>
      </SettingsProvider>
    </StrictMode>,
  );
}

void bootstrap();
