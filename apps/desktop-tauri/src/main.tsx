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
import { ServerSessionProvider } from "./features/servers/server-session-provider";
import { createServerRegistry } from "./lib/server-registry";
import { createServerRuntimeManager } from "./lib/server-runtime";

/**
 * Settings load before the first paint (locale and theme decide what it looks like). The active
 * server's secure auth session is hydrated by the runtime manager before its provider mounts:
 * `crossDomainClient` reads its cookie synchronously as soon as `ConvexBetterAuthProvider` mounts.
 */
async function bootstrap(): Promise<void> {
  window.api = createTauriDesktopApi();
  const settings = await window.api.settings.get();
  const registry = createServerRegistry();
  const manager = createServerRuntimeManager({ registry });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <SettingsProvider initialSettings={settings}>
        <ThemeEffect />
        <I18nRoot>
          <ServerSessionProvider registry={registry} manager={manager}>
            {(runtime) => (
              <ConvexBetterAuthProvider
                client={runtime.convexClient}
                authClient={runtime.auth.authClient}
              >
                <App
                  serverProfile={runtime.profile}
                  authClient={runtime.auth.authClient}
                  convexClient={runtime.convexClient}
                  sessionStore={runtime.auth.sessionStore}
                  onClearSession={runtime.auth.clearSession}
                />
              </ConvexBetterAuthProvider>
            )}
          </ServerSessionProvider>
        </I18nRoot>
      </SettingsProvider>
    </StrictMode>,
  );
}

if (new URLSearchParams(window.location.search).get("window") === "recorder") {
  // The menu bar panel is a separate, light webview: it never loads the app, auth or sync.
  void import("./features/recorder-panel/panel-entry").then((entry) => entry.mountRecorderPanel());
} else {
  void bootstrap();
}
