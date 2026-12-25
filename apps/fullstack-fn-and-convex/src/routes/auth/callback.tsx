import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { env } from "@/env/client";
import { sessionKeys } from "@/hooks/use-session";
import { safeRedirect } from "@/lib/redirect";
import { liftRetiredMarker } from "@/lib/sync/open-web-replica";

const styles = stylex.create({
  page: {
    alignItems: "center",
    backgroundColor: "var(--background)",
    color: "var(--muted-foreground)",
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
    justifyContent: "center",
    minHeight: "100svh",
  },
});

export const Route = createFileRoute("/auth/callback")({
  head: () => ({
    meta: [{ title: "Signing in — Rumik" }],
  }),
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const redirect = safeRedirect(search.redirect);
    return redirect === undefined ? {} : { redirect };
  },
  component: AuthCallbackPage,
});

function AuthCallbackPage() {
  const { isAuthenticated, userId } = Route.useRouteContext();
  const { redirect: redirectTo } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    let active = true;
    const finish = async () => {
      if (!isAuthenticated || userId === null) {
        if (active) {
          await navigate({
            to: "/auth/login",
            search: redirectTo ? { redirect: redirectTo } : {},
            replace: true,
          });
        }
        return;
      }
      await liftRetiredMarker(env.VITE_CONVEX_URL, userId);
      await queryClient.invalidateQueries({ queryKey: sessionKeys.all });
      if (active) {
        await navigate({ href: redirectTo ?? "/", replace: true });
      }
    };
    void finish();
    return () => {
      active = false;
    };
  }, [isAuthenticated, navigate, queryClient, redirectTo, userId]);

  return (
    <main {...stylex.props(styles.page)} role="status">
      Finishing sign-in…
    </main>
  );
}
