import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * The webview is a different origin from the Convex site, so the session lives in `localStorage`
 * (`crossDomainClient`'s default storage) and travels in the `Better-Auth-Cookie` header.
 */
export const authClient = createAuthClient({
  baseURL: import.meta.env.VITE_CONVEX_SITE_URL,
  plugins: [convexClient(), crossDomainClient()],
});
