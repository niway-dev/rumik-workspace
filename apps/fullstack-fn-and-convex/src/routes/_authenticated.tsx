import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { BootSplash } from "@/components/boot-splash";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ context, location }) => {
    if (!context.isAuthenticated) {
      // `location.href` is a path on this origin; the sign-in page validates it again with `safeRedirect`.
      throw redirect({ to: "/auth/login", search: { redirect: location.href } });
    }
  },
  component: Outlet,
  pendingComponent: BootSplash,
});
