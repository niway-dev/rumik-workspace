import { createContext, useContext } from "react";
import type { TwoStepSettingsClient } from "@rumik/web-ui";

/**
 * What the gate lets the workspace area do about the account: close the profile (drop the cached
 * profile and end the session). The gate provides it while a replica is open; outside the gate it
 * is `null` and the account menu renders nothing.
 */
export const AccountActionsContext = createContext<(() => Promise<void>) | null>(null);

export const useCloseProfile = () => useContext(AccountActionsContext);

/** Switches the open workspace within the active deployment (same session and replica slot). */
export interface WorkspaceActions {
  switchWorkspace(workspaceId: string): void;
}

/**
 * What the signed-in shell can do with workspaces inside the active deployment. `null` outside the
 * gate (a shell test rendered alone has no workspace to switch to).
 */
export const WorkspaceActionsContext = createContext<WorkspaceActions | null>(null);

export const useWorkspaceActions = () => useContext(WorkspaceActionsContext);

/** Who is signed in, for the rail's account control; `null` outside the gate. */
export type AccountIdentity = { email: string; name: string };

export const AccountIdentityContext = createContext<AccountIdentity | null>(null);

export const useAccountIdentity = () => useContext(AccountIdentityContext);

export type TwoStepAccount = { client: TwoStepSettingsClient; enabled: boolean | null };

export const TwoStepAccountContext = createContext<TwoStepAccount | null>(null);

export const useTwoStepAccount = () => useContext(TwoStepAccountContext);

/** How long a sign-out request may take before the local session is cleared without waiting for it. */
export const SIGN_OUT_REQUEST_TIMEOUT_MS = 5_000;

export interface SignOutServerSessionResult {
  readonly signOutFailed: boolean;
  readonly clearSessionError: unknown | null;
}

/**
 * Signs out one server profile and clears ONLY that profile's in-memory session cache and secure
 * storage slot. Runs `clearSession` in `finally` so an offline sign-out still removes the local
 * session for that profile while leaving every other server profile untouched.
 *
 * Keychain clear failures are never swallowed silently: they are logged, reported via
 * `onClearSessionError`, and returned so the UI can warn the user that the previous session may
 * still exist in the OS keychain.
 */
export async function signOutServerSession({
  signOut,
  clearSession,
  onClearSessionError,
}: {
  signOut: () => Promise<unknown>;
  clearSession?: () => Promise<void>;
  onClearSessionError?: (error: unknown) => void;
}): Promise<SignOutServerSessionResult> {
  let signOutFailed = false;
  let clearSessionError: unknown | null = null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // An unreachable server can leave the request pending for good; the local session must not wait on it.
    await Promise.race([
      signOut(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("sign-out timed out")),
          SIGN_OUT_REQUEST_TIMEOUT_MS,
        );
      }),
    ]);
  } catch {
    // Offline, the server cannot end the session. Local profile state is still cleared below.
    signOutFailed = true;
  } finally {
    clearTimeout(timer);
    if (clearSession) {
      try {
        await clearSession();
      } catch (error: unknown) {
        clearSessionError = error;
        console.error("[account-actions] failed to clear auth session from secure storage", error);
        onClearSessionError?.(error);
      }
    }
  }

  return { signOutFailed, clearSessionError };
}
