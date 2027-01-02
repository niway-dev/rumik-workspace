import { convexBetterAuthReactStart } from "@convex-dev/better-auth/react-start";
import { env } from "@/env/server";
import { withVisitorIp } from "./visitor-ip";

// Better Auth runs inside the Convex deployment; this file only proxies to it.
const proxy = convexBetterAuthReactStart({
  convexUrl: env.VITE_CONVEX_URL,
  convexSiteUrl: env.VITE_CONVEX_SITE_URL,
});

export const { getToken, fetchAuthQuery } = proxy;

export const handler = (request: Request): Promise<Response> =>
  proxy.handler(withVisitorIp(request, env.AUTH_PROXY_SECRET));
