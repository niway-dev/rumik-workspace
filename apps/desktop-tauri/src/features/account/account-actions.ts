import { createContext, useContext } from "react";

/**
 * What the gate lets the workspace area do about the account: close the profile (drop the cached
 * profile and end the session). The gate provides it while a replica is open; outside the gate it
 * is `null` and the account menu renders nothing.
 */
export const AccountActionsContext = createContext<(() => Promise<void>) | null>(null);

export const useCloseProfile = () => useContext(AccountActionsContext);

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

  try {
    await signOut();
  } catch {
    // Offline, the server cannot end the session. Local profile state is still cleared below.
    signOutFailed = true;
  } finally {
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
