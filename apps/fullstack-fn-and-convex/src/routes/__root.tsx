import type { ConvexQueryClient } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";

import * as stylex from "@stylexjs/stylex";
import { Toaster } from "@rumik/web-ui";

import appCss from "../index.css?url";
import { getAuthSession } from "@/lib/auth/get-auth-session";
import { authClient } from "@/lib/auth/auth-client";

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
      // Safari does not reliably render SVG favicons, so the PNG and ICO links
      // are the fallbacks it can use; the SVG stays first for browsers that do.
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
    };
  },
});

const styles = stylex.create({
  shell: {
    minHeight: "100svh",
  },
});

// Critical inline styles to prevent flash of unstyled content
const criticalStyles = `
  html, body {
    background-color: #0a0a09;
    color: #e6e6e3;
    color-scheme: dark;
    margin: 0;
    padding: 0;
  }
`;

function RootDocument() {
  const { token, convexQueryClient } = Route.useRouteContext();

  return (
    <ConvexBetterAuthProvider
      client={convexQueryClient.convexClient}
      authClient={authClient}
      initialToken={token}
    >
      <html lang="en" className="dark" suppressHydrationWarning>
        <head>
          <style dangerouslySetInnerHTML={{ __html: criticalStyles }} />
          <HeadContent />
        </head>
        <body suppressHydrationWarning>
          <div {...stylex.props(styles.shell)}>
            <div>
              <Outlet />
            </div>
          </div>
          <Toaster richColors />
          <TanStackRouterDevtools position="bottom-left" />
          <ReactQueryDevtools position="bottom" buttonPosition="bottom-right" />
          <Scripts />
        </body>
      </html>
    </ConvexBetterAuthProvider>
  );
}
