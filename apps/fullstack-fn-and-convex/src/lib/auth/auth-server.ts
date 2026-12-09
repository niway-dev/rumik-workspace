import { convexBetterAuthReactStart } from "@convex-dev/better-auth/react-start";
import { env } from "@/env/server";

// Better Auth runs inside the Convex deployment; this file only proxies to it.
export const { handler, getToken, fetchAuthQuery } = convexBetterAuthReactStart({
  convexUrl: env.VITE_CONVEX_URL,
  convexSiteUrl: env.VITE_CONVEX_SITE_URL,
});
