import { createContext, useContext } from "react";

/**
 * What the gate lets the workspace area do about the account: close the profile (drop the cached
 * profile and end the session). The gate provides it while a replica is open; outside the gate it
 * is `null` and the account menu renders nothing.
 */
export const AccountActionsContext = createContext<(() => Promise<void>) | null>(null);

export const useCloseProfile = () => useContext(AccountActionsContext);
