import type { ConvexQueryClient } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";

import * as stylex from "@stylexjs/stylex";
import { Toaster } from "@rumik/web-ui";

import Header from "../components/header";
import appCss from "../index.css?url";
import { getAuthSession } from "@/lib/auth/get-auth-session";
import { authClient } from "@/lib/auth/auth-client";
import { useSession } from "@/hooks/use-session";

export interface RouterAppContext {
  queryClient: QueryClient;
  convexQueryClient: ConvexQueryClient;
  isAuthenticated: boolean;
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
        title: "Fullstack FN + Convex",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  component: RootDocument,
  staleTime: 10 * 60 * 1000, // 10 minutes
  // NOTE: beforeLoad runs on every route tree evaluation. After sign-in,
  // router.invalidate() re-runs this, then the login page's redirect to /todos
  // triggers a second evaluation — resulting in 2 session fetches. This is
  // inherent to TanStack Router's redirect flow (beforeLoad is not subject to
  // staleTime like loaders). The cost is minimal since it only happens on
  // sign-in/sign-up/sign-out, not during normal navigation.
  beforeLoad: async ({ context }) => {
    const { token } = await getAuthSession();
    if (token !== null) {
      context.convexQueryClient.serverHttpClient?.setAuth(token);
    }
    return {
      token,
      isAuthenticated: token !== null,
    };
  },
});

const styles = stylex.create({
  shell: {
    minHeight: "100svh",
  },
  // Clears the fixed header (48px).
  main: {
    paddingTop: "48px",
  },
});

// Critical inline styles to prevent flash of unstyled content
const criticalStyles = `
  html, body {
    background-color: oklch(14.5% 0 0);
    color: oklch(98.5% 0 0);
    margin: 0;
    padding: 0;
  }
`;

function RootDocument() {
  const { token, isAuthenticated, convexQueryClient } = Route.useRouteContext();
  const { session } = useSession();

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
            <Header
              isAuthenticated={isAuthenticated}
              userName={session?.user?.name ?? ""}
              userEmail={session?.user?.email ?? ""}
            />
            <main {...stylex.props(styles.main)}>
              <Outlet />
            </main>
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
