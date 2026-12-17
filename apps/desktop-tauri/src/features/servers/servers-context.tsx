import { createContext, useContext } from "react";
import type { ServerProfile } from "@/lib/server-profile";

/** An invite the member trusted and connected for, waiting for a signed-in session to accept it. */
export interface PendingInvite {
  readonly profileId: string;
  readonly token: string;
}

/**
 * What the screens inside the app can do about servers. `null` outside `ServerSessionProvider`
 * (a component test, a shell rendered alone): the switcher button and Google sign-in then do not
 * render, and every existing flow behaves as it did with one server.
 */
export interface ServersApi {
  readonly profiles: readonly ServerProfile[];
  readonly activeServerId: string | null;
  openSwitcher(): void;
  /** Starts the system-browser Google sign-in for the active server; returns the sign-in URL. */
  startGoogleSignIn(): Promise<string>;
  /**
   * Finishes a browser sign-in from a pasted `rumik://auth/callback` link, for when the browser
   * cannot hand it to the app (a `tauri dev` build on macOS owns no scheme). Same checks as a
   * delivered link, the `state` nonce included; a problem shows in the window's notice.
   */
  completeSignInFromLink(raw: string): Promise<void>;
  /** Increments whenever a browser sign-in finished and its session was stored. */
  readonly signInSignal: number;
  /** The last browser Google sign-in that failed, for the sign-in screen of that server. */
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
