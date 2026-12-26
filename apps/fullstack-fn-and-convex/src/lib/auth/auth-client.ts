import { createAuthClient } from "better-auth/react";
import { convexClient } from "@convex-dev/better-auth/client/plugins";
import { withTokenRetry } from "./token-retry";

export const authClient = createAuthClient({
  fetchOptions: {
    credentials: "include",
  },
  plugins: [convexClient()],
});

/** What the Convex provider signs its socket with. Module-level: the provider keys on identity. */
export const convexAuthClient = withTokenRetry(authClient);
