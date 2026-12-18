import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { api } from "@rumik/convex-api/convex/_generated/api";

export const Route = createFileRoute("/")({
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
function WorkspaceRedirect() {
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  if (workspaces === undefined) return null;
  const first = workspaces[0];
  if (first === undefined) return <Navigate to="/onboarding" replace />;
  return <Navigate to="/w/$slug" params={{ slug: first.slug }} replace />;
}
