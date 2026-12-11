import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AppShell } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { Notice } from "@/components/page";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";
import { SyncProvider } from "@/lib/sync/sync-provider";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorData } from "@/lib/convex-errors";

export const Route = createFileRoute("/_authenticated/w/$slug")({
  component: WorkspaceLayout,
});

function WorkspaceLayout() {
  const { slug } = Route.useParams();
  const navigate = useNavigate();
  const workspace = useWorkspaceBySlug(slug);
  // A slug that was found on this mount and then disappeared means access was lost while open.
  const readySlug = useRef<string | null>(null);
  const wasReady = readySlug.current === slug;

  useEffect(() => {
    if (workspace.status === "ready") readySlug.current = slug;
    if (workspace.status === "missing" && readySlug.current === slug) void navigate({ to: "/" });
  }, [workspace.status, slug, navigate]);

  if (workspace.status === "loading") return <Loader />;
  if (workspace.status === "missing") {
    if (wasReady) return null;
    return (
      <Notice>
        <p>Workspace not found</p>
        <Link to="/">Back to your workspaces</Link>
      </Notice>
    );
  }
  return <ReadyLayout slug={slug} workspaceId={workspace.workspaceId} role={workspace.role} />;
}

function ReadyLayout({
  slug,
  workspaceId,
  role,
}: {
  slug: string;
  workspaceId: string;
  role: "owner" | "admin" | "member";
}) {
  const navigate = useNavigate();
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const revoked =
    errorData(details.error)?.code === "MEMBER_REVOKED" ||
    errorData(teams.error)?.code === "MEMBER_REVOKED";

  useEffect(() => {
    // `/` re-reads `listMyWorkspaces`, which no longer lists a suspended or removed workspace.
    // A cached error from an earlier visit is not a revocation until the refetch confirms it.
    if (revoked && !details.isFetching && !teams.isFetching) void navigate({ to: "/" });
  }, [revoked, details.isFetching, teams.isFetching, navigate]);

  return (
    // Keyed by workspace: switching workspaces builds a new replica and engine, never mixes rows.
    <SyncProvider key={workspaceId} workspaceId={workspaceId}>
      <AppShell
        sidebar={
          <WorkspaceSidebar
            slug={slug}
            workspaceId={workspaceId}
            workspaceName={details.data?.name ?? slug}
            isAdmin={role === "owner" || role === "admin"}
          />
        }
      >
        <Outlet />
      </AppShell>
    </SyncProvider>
  );
}
