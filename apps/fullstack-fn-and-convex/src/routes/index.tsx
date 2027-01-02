import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { BootSplash } from "@/components/boot-splash";
import { WorkspaceRedirectError } from "@/components/route-fallbacks";
import { useSignOut } from "@/hooks/use-session";

export const Route = createFileRoute("/")({
  pendingComponent: BootSplash,
  head: () => ({
    meta: [
      {
        title: "Rumik — Workspace",
      },
      {
        name: "description",
        content:
          "Local-first, keyboard-first workspace for docs, specs, and issues — built for human and AI agent teams on Convex.",
      },
    ],
  }),
  beforeLoad: ({ context }) => {
    if (!context.isAuthenticated) {
      throw redirect({ to: "/auth/login" });
    }
  },
  component: WorkspaceRedirect,
});

/** Signed in: forward to the first workspace by name, or to onboarding when there is none. */
export function WorkspaceRedirect() {
  const {
    data: workspaces,
    isError,
    isFetching,
    refetch,
  } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const signOut = useSignOut();
  const [signingOut, setSigningOut] = useState(false);

  if (isError) {
    return (
      <WorkspaceRedirectError
        retrying={isFetching}
        signingOut={signingOut}
        onRetry={() => void refetch()}
        onSignOut={() => {
          setSigningOut(true);
          void signOut.mutateAsync().then(
            (signedOut) => {
              if (!signedOut) setSigningOut(false);
            },
            () => {
              toast.error("Could not sign out. Check your connection and try again.");
              setSigningOut(false);
            },
          );
        }}
      />
    );
  }
  if (workspaces === undefined) return <BootSplash />;
  const first = workspaces[0];
  if (first === undefined) return <Navigate to="/onboarding" replace />;
  return <Navigate to="/w/$slug" params={{ slug: first.slug }} replace />;
}
