import { useLayoutEffect, useRef } from "react";
import { useKeyboardLayer } from "@rumik/web-ui";
import {
  AccountGate,
  type GateAuthClient,
  type GateConvexClient,
  type GateSessionStore,
} from "@/features/account/account-gate";
import { InviteAcceptor } from "@/features/servers/invite-acceptor";
import { PreSessionScreens } from "@/features/servers/pre-session-screens";
import { useServers } from "@/features/servers/servers-context";
import { DesktopShell } from "@/features/issues/desktop-shell";
import { DesktopTabsProvider } from "@/features/tabs/desktop-tabs-provider";
import { useChromeShortcuts } from "@/features/tabs/use-desktop-shortcuts";
import { WindowChrome, WindowChromeProvider, useWindowChrome } from "@/features/tabs/window-chrome";
import { defaultServerAuth, defaultServerProfile } from "@/lib/auth-client";
import { getDefaultConvexClient } from "@/lib/convex";
import { serverHost, type ServerProfile } from "@/lib/server-profile";
import { SettingsPage } from "@/features/settings/settings-page";
import styles from "./app.module.css";

export interface AppProps {
  serverProfile?: ServerProfile;
  authClient?: GateAuthClient;
  convexClient?: GateConvexClient;
  sessionStore?: GateSessionStore;
  onClearSession?: () => Promise<void>;
}

/**
 * The window: an always-on chrome strip over the account gate. Signed in, the gate shows the
 * desktop shell, which puts its tab bar in the strip and opens Settings as a tab. Signed out (or
 * on the splash, the chooser, Join, Invite or a failure card) the strip carries a Settings button
 * instead, so Settings stays reachable without an account.
 */
export function App({
  serverProfile = defaultServerProfile,
  authClient = defaultServerAuth.authClient,
  convexClient = getDefaultConvexClient(),
  sessionStore = defaultServerAuth.sessionStore,
  onClearSession = defaultServerAuth.clearSession,
}: AppProps = {}) {
  return (
    <WindowChromeProvider>
      <div className={styles.shell}>
        <WindowChrome />
        <AppBody
          serverProfile={serverProfile}
          authClient={authClient}
          convexClient={convexClient}
          sessionStore={sessionStore}
          onClearSession={onClearSession}
        />
      </div>
    </WindowChromeProvider>
  );
}

function AppBody({
  serverProfile,
  authClient,
  convexClient,
  sessionStore,
  onClearSession,
}: Required<AppProps>) {
  const settingsOpen = useWindowChrome()?.settingsOpen ?? false;
  const servers = useServers();
  useChromeShortcuts();
  const preSessionScreen = servers?.preSession.screen ?? "signin";
  const showsChooser = preSessionScreen === "choose";
  const showsPreSessionOverlay = preSessionScreen === "join" || preSessionScreen === "invite";
  const typed = useRef(false);
  const overlay = useKeyboardLayer<HTMLDivElement>({
    open: showsPreSessionOverlay,
    onEscape: () => {
      // Same as the card's Back, which only exists with a workspace to go back to. Something typed
      // or pasted here is not saved anywhere, so then only Back itself leaves.
      if (typed.current || (servers?.profiles.length ?? 0) === 0) return;
      servers?.backToPrevious();
    },
    // "Add a workspace" opens this from a menu that closes with it.
    returnFocus: () => document.querySelector<HTMLElement>("[data-workspace-switcher-trigger]"),
  });
  // An invite link replaces the join card: what was typed there is gone, and so is its focus.
  useLayoutEffect(() => {
    typed.current = false;
    const layer = overlay.ref.current;
    if (layer !== null && !layer.contains(document.activeElement)) layer.focus();
  }, [overlay.ref, preSessionScreen]);
  return (
    <main className={settingsOpen ? styles.main : styles.mainFull}>
      {/*
        The account gate is hidden, not unmounted, while the strip's own Settings shows (signed
        out only): leaving it must not reset the sign-in screen, nor stop the sync engine or close
        the replica should it be showing the shell. Inside the shell, only the active desktop tab
        mounts a screen.
      */}
      <div hidden={settingsOpen} className={styles.issues}>
        {showsChooser ? (
          <div className={styles.preSession}>
            <PreSessionScreens />
          </div>
        ) : (
          <>
            <div
              className={styles.shellLayer}
              inert={showsPreSessionOverlay ? true : undefined}
              aria-hidden={showsPreSessionOverlay ? "true" : undefined}
              data-shell-layer=""
            >
              <AccountGate
                serverProfile={serverProfile}
                serverProfileId={serverProfile.id}
                deploymentUrl={serverProfile.convexUrl}
                siteUrl={serverProfile.convexSiteUrl}
                authClient={authClient}
                convexClient={convexClient}
                sessionStore={sessionStore}
                onClearSession={onClearSession}
                webUrl={serverProfile.webUrl ?? ""}
                workspaceName={serverProfile.label}
                workspaceHost={serverHost(serverProfile)}
                onGoogleSignIn={servers?.startGoogleSignIn}
                externalSignInSignal={servers?.signInSignal}
              >
                <DesktopTabsProvider>
                  <DesktopShell />
                </DesktopTabsProvider>
              </AccountGate>
            </div>
            {showsPreSessionOverlay ? (
              <div
                className={styles.preSessionOverlay}
                role="dialog"
                aria-modal="true"
                aria-label={
                  preSessionScreen === "invite" ? "Workspace invitation" : "Join a workspace"
                }
                data-pre-session-overlay=""
                tabIndex={-1}
                onInput={() => (typed.current = true)}
                {...overlay}
              >
                <PreSessionScreens />
              </div>
            ) : null}
          </>
        )}
      </div>
      {servers?.pendingInvite ? <InviteAcceptor /> : null}
      {settingsOpen ? (
        <div className={styles.content}>
          <SettingsPage />
        </div>
      ) : null}
    </main>
  );
}
