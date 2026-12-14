import { createContext, useContext } from "react";

/**
 * What the gate lets the workspace area do about the account: close the profile (drop the cached
 * profile and end the session). The gate provides it while a replica is open; outside the gate it
 * is `null` and the account menu renders nothing.
 */
export const AccountActionsContext = createContext<(() => Promise<void>) | null>(null);

export const useCloseProfile = () => useContext(AccountActionsContext);

/**
 * Signs out one server profile and clears ONLY that profile's in-memory session cache and secure
 * storage slot. Runs `clearSession` in `finally` so an offline sign-out still removes the local
 * session for that profile while leaving every other server profile untouched.
 */
export async function signOutServerSession({
  signOut,
  clearSession,
}: {
  signOut: () => Promise<unknown>;
  clearSession?: () => Promise<void>;
}): Promise<void> {
  try {
    await signOut();
  } catch {
    // Offline, the server cannot end the session. Local profile state is still cleared below.
  } finally {
    if (clearSession) {
      try {
        await clearSession();
      } catch {
        // In-memory cache was cleared synchronously; a secure-storage error must not block sign-out.
      }
    }
  }
}
