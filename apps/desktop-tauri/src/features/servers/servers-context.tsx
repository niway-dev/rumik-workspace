import { createContext, useContext } from "react";
import type { InviteAccountInput } from "@rumik/web-ui";
import type { ServerProfile } from "@/lib/server-profile";
import type { PreSessionState } from "./pre-session-state";

/** An invite the member confirmed and connected for, waiting for a signed-in session to accept it. */
export interface PendingInvite {
  readonly profileId: string;
  readonly token: string;
}

/** The RFC 8252 browser sign-in currently in progress, for the sign-in or invite handoff notice. */
export interface GoogleHandoff {
  readonly profileId: string;
  readonly authUrl: string | null;
  readonly browserOpened: boolean;
}

/**
 * What the screens inside the app can do about workspaces. `null` outside `ServerSessionProvider`
 * (a component test, a shell rendered alone): the sign-in and switcher then behave as a
 * single-workspace install.
 */
export interface ServersApi {
  readonly profiles: readonly ServerProfile[];
  readonly activeServerId: string | null;
  /** The Cloud site origin compiled into this build, trusted for the Cloud tag. */
  readonly trustedCloudOrigin: string;
  readonly preSession: PreSessionState;
  /** Hydrated keychain session status per profile id, for chooser rows and launch decisions. */
  readonly sessionStatus: Readonly<Record<string, boolean>>;
  /** Changes and doc drafts only on this device, of each profile's last workspace, when a chooser is open. */
  readonly unsyncedCounts: Readonly<Record<string, number>>;
  openChooser(): void;
  openJoin(): void;
  backToPrevious(): void;
  findJoin(raw: string): Promise<void>;
  continueJoin(): void;
  selectProfile(id: string): void;
  copyWorkspaceAddress(id: string): Promise<void>;
  removeProfile(id: string): Promise<void>;
  recordWorkspaces(
    profileId: string,
    workspaces: readonly { workspaceId: string; name: string; slug: string }[],
  ): void;
  /** Re-reads one profile's keychain session status into `sessionStatus` (no network call). */
  refreshSessionStatus(profileId: string): void;
  createCloudWorkspace(): void;
  goToRumik(): void;
  inviteCreateAccount(input: InviteAccountInput): Promise<void>;
  inviteGoogleSignIn(): Promise<void>;
  inviteSignIn(): void;
  inviteAccept(): Promise<void>;
  inviteSignOutAndSwitch(): Promise<void>;
  /** Starts the system-browser Google sign-in for the active workspace; returns the sign-in URL. */
  startGoogleSignIn(): Promise<string>;
  /**
   * Finishes a browser sign-in from a pasted `rumik://auth/callback` link, for when the browser
   * cannot hand it to the app (a `tauri dev` build on macOS owns no scheme). Same checks as a
   * delivered link, the `state` nonce included; a problem shows in the window's notice.
   */
  completeSignInFromLink(raw: string): Promise<void>;
  /** Increments whenever a browser sign-in finished and its session was stored. */
  readonly signInSignal: number;
  /** The browser Google sign-in currently waiting for its callback, for that profile's screen. */
  readonly googleHandoff: GoogleHandoff | null;
  /** The last browser Google sign-in that failed, for the sign-in screen of that workspace. */
  readonly googleFailure: GoogleFailure | null;
  clearGoogleFailure(): void;
  readonly pendingInvite: PendingInvite | null;
  clearPendingInvite(): void;
  reportError(message: string): void;
}

export interface GoogleFailure {
  /** Changes on every failure, so the screen can react to a repeat of the same one. */
  readonly id: number;
  readonly profileId: string;
  readonly title: string;
  readonly body: string;
}

export const ServersContext = createContext<ServersApi | null>(null);

export const useServers = (): ServersApi | null => useContext(ServersContext);
