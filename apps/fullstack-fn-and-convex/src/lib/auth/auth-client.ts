import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { convexClient } from "@convex-dev/better-auth/client/plugins";
import { withIdentityRestore } from "./identity-restore";
import { withTokenRetry } from "./token-retry";

export const authClient = createAuthClient({
  fetchOptions: {
    credentials: "include",
  },
  plugins: [convexClient(), twoFactorClient()],
});

const restorable = withIdentityRestore(withTokenRetry(authClient));

/** What the Convex provider signs its socket with. Module-level: the provider keys on identity. */
export const convexAuthClient = restorable.client;

/** Checks the session with the server and, when it is valid, signs the Convex socket again. */
export const restoreIdentity = restorable.restore;
