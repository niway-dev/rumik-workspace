import { ConvexQueryClient } from "@convex-dev/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";

import Loader from "./components/loader";
import { ErrorFallback, NotFoundFallback } from "./components/route-fallbacks";
import { env } from "./env/client";
import { NONCE_REQUEST_HEADER } from "./lib/security/headers";
import { createQueryClient } from "./lib/query-client";
import { startTelemetry } from "./lib/telemetry";
import { routeTree } from "./routeTree.gen";

// Nonce contract: docs/features/production-deploy.md.
const readNonce = createIsomorphicFn()
  .client(() => undefined)
  .server(() => getRequestHeader(NONCE_REQUEST_HEADER));

export const getRouter = () => {
  const convexQueryClient = new ConvexQueryClient(env.VITE_CONVEX_URL, { expectAuth: true });
  const queryClient = createQueryClient(convexQueryClient);
  convexQueryClient.connect(queryClient);

  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    context: {
      queryClient,
      convexQueryClient,
      isAuthenticated: false,
      userId: null,
    },
    defaultPendingComponent: () => <Loader />,
    defaultNotFoundComponent: NotFoundFallback,
    defaultErrorComponent: ErrorFallback,
    ssr: { nonce: readNonce() },
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  // Browser only: the server builds a router for every request.
  if (typeof window !== "undefined") {
    startTelemetry({
      router,
      convexClient: convexQueryClient.convexClient,
      key: env.VITE_POSTHOG_KEY,
    });
    console.info("Rumik web is running");
  }
  return router;
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
