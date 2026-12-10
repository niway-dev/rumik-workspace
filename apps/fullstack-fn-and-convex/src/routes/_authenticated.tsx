import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { AppShell, Button, RumikSidebar } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { useSignOut } from "@/hooks/use-session";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async (ctx) => {
    const { isAuthenticated } = ctx.context;

    if (!isAuthenticated) {
      throw redirect({ to: "/auth/login" });
    }
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const signOut = useSignOut();

  return (
    <AppShell
      sidebar={
        <RumikSidebar
          workspaceName="Rumik"
          sections={[]}
          footer={
            <>
              <span>{user?.email ?? ""}</span>
              <Button variant="outline" size="sm" onClick={() => signOut.mutate()}>
                Sign out
              </Button>
            </>
          }
        />
      }
    >
      <Outlet />
    </AppShell>
  );
}
