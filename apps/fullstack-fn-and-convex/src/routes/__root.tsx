import type { ConvexQueryClient } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";

import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import appCss from "../index.css?url";
import { getAuthSession } from "@/lib/auth/get-auth-session";
import { convexAuthClient } from "@/lib/auth/auth-client";
import { ThemeDocument, ThemeEffect, ThemedToaster } from "@/components/theme/theme-document";
import { getThemePreference } from "@/lib/theme/request-preference";
import { ServerThemeProvider } from "@/lib/theme/store";
import { env } from "@/env/client";
import { DevBadge, FeatureFlagsProvider } from "@rumik/web-ui";

export interface RouterAppContext {
  queryClient: QueryClient;
  convexQueryClient: ConvexQueryClient;
  isAuthenticated: boolean;
  /** The signed-in member's id from the server session, or `null`; keys the local replica. */
  userId: string | null;
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Rumik",
      },
    ],
    links: [
      // Favicon set and its order: docs/brand/README.md.
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "icon", href: "/favicon-32.png", type: "image/png", sizes: "32x32" },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  component: RootDocument,
  staleTime: 10 * 60 * 1000, // 10 minutes
  // NOTE: beforeLoad runs on every route tree evaluation. After sign-in,
  // router.invalidate() re-runs this, then the login page's redirect to /
  // triggers a second evaluation — resulting in 2 session fetches. This is
  // inherent to TanStack Router's redirect flow (beforeLoad is not subject to
  // staleTime like loaders). The cost is minimal since it only happens on
  // sign-in/sign-up/sign-out, not during normal navigation.
  beforeLoad: async ({ context }) => {
    const { token, userId } = await getAuthSession();
    if (token !== null) {
      context.convexQueryClient.serverHttpClient?.setAuth(token);
    }
    return {
      token,
      userId,
      isAuthenticated: token !== null,
      themePreference: getThemePreference(),
    };
  },
});

const styles = stylex.create({
  shell: {
    minHeight: "100svh",
  },
});

function RootDocument() {
  const { token, convexQueryClient, themePreference } = Route.useRouteContext();
  // The first value only: later choices move classes on the document, not these props.
  const [renderedTheme] = useState(themePreference);

  return (
    <ConvexBetterAuthProvider
      client={convexQueryClient.convexClient}
      authClient={convexAuthClient}
      initialToken={token}
    >
      <ServerThemeProvider value={renderedTheme}>
        <ThemeDocument preference={renderedTheme} head={<HeadContent />}>
          <ThemeEffect />
          <FeatureFlagsProvider enabled={import.meta.env.DEV}>
            <div {...stylex.props(styles.shell)}>
              <div>
                <Outlet />
              </div>
            </div>
            <ThemedToaster />
            <TanStackRouterDevtools position="bottom-left" />
            <ReactQueryDevtools position="bottom" buttonPosition="bottom-right" />
            {import.meta.env.DEV ? <DevBadge floating deploymentUrl={env.VITE_CONVEX_URL} /> : null}
          </FeatureFlagsProvider>
          <Scripts />
        </ThemeDocument>
      </ServerThemeProvider>
    </ConvexBetterAuthProvider>
  );
}
