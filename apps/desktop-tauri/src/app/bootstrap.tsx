import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { FeatureFlagsProvider } from "@rumik/web-ui";
import { createTauriDesktopApi } from "../api/tauri-desktop-api";
import { ServerSessionProvider } from "../features/servers/server-session-provider";
import { AppToasts } from "../features/updates/app-toasts";
import { createServerRegistry } from "../lib/server-registry";
import { createServerRuntimeManager } from "../lib/server-runtime";
import { App } from "./app";
import { I18nRoot } from "./i18n-root";
import { guardNativeContextMenu } from "./native-context-menu";
import { SettingsProvider } from "./settings-context";
import { ThemeEffect } from "./theme";

/**
 * Settings load before the first paint (locale and theme decide what it looks like). The active
 * server's secure auth session is hydrated by the runtime manager before its provider mounts:
 * `crossDomainClient` reads its cookie synchronously as soon as `ConvexBetterAuthProvider` mounts.
 */
export async function bootstrap(): Promise<void> {
  guardNativeContextMenu({ dev: import.meta.env.DEV, root: document });
  window.api = createTauriDesktopApi();
  const settings = await window.api.settings.get();
  const registry = createServerRegistry();
  const manager = createServerRuntimeManager({ registry });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <SettingsProvider initialSettings={settings}>
        <ThemeEffect />
        <I18nRoot>
          <FeatureFlagsProvider enabled={import.meta.env.DEV}>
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
            <AppToasts />
          </FeatureFlagsProvider>
        </I18nRoot>
      </SettingsProvider>
    </StrictMode>,
  );
}
