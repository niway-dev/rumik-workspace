import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import { AppShell, CommandRegistryProvider } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { Notice } from "@/components/page";
import { WorkspaceCommandMenu } from "@/components/command-menu/workspace-commands";
import { DocsSidebar } from "@/components/docs/docs-sidebar";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";
import { docsLocationOf } from "@/lib/docs/docs-nav";
import { env } from "@/env/client";
import { wipeRevokedWorkspace } from "@/lib/sync/open-web-replica";
import { SyncProvider } from "@/lib/sync/sync-provider";
import { useSession } from "@/hooks/use-session";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorData } from "@/lib/convex-errors";

export const Route = createFileRoute("/_authenticated/w/$slug")({
  component: WorkspaceLayout,
});

function WorkspaceLayout() {
  const { slug } = Route.useParams();
  const navigate = useNavigate();
  const { userId: serverUserId } = Route.useRouteContext();
  const { session } = useSession();
  // The SSR id can be null (no token); the session names the member the provider opens for, so
  // the revocation wipe must use the same id.
  const userId = session?.user.id ?? serverUserId;
  const workspace = useWorkspaceBySlug(slug);
  // A slug that was found on this mount and then disappeared means access was lost while open.
  // The id is remembered because the slug no longer resolves once the workspace is gone.
  const readySlug = useRef<{ slug: string; workspaceId: string } | null>(null);
  const leftWorkspace = useRef<string | null>(null);
  const wasReady = readySlug.current?.slug === slug;
  const readyId = workspace.status === "ready" ? workspace.workspaceId : null;
  const missing = workspace.status === "missing";

  useEffect(() => {
    if (readyId !== null) readySlug.current = { slug, workspaceId: readyId };
  }, [slug, readyId]);

  useEffect(() => {
    const known = readySlug.current;
    if (!missing || known === null || known.slug !== slug || leftWorkspace.current === slug) return;
    leftWorkspace.current = slug;
    // The folder is deleted once the unmounting provider has released the workspace lock.
    if (userId !== null) {
      void wipeRevokedWorkspace({
        deploymentUrl: env.VITE_CONVEX_URL,
        userId,
        workspaceId: known.workspaceId,
      });
    }
    void navigate({ to: "/" });
  }, [missing, slug, userId, navigate]);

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
  return (
    <ReadyLayout
      slug={slug}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
      userId={userId}
    />
  );
}

function ReadyLayout({
  slug,
  workspaceId,
  role,
  userId,
}: {
  slug: string;
  workspaceId: string;
  role: "owner" | "admin" | "member";
  userId: string | null;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Inside Docs the workspace sidebar gives way to the single Docs Explorer.
  const docsLocation = docsLocationOf(pathname, slug);
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const revoked =
    errorData(details.error)?.code === "MEMBER_REVOKED" ||
    errorData(teams.error)?.code === "MEMBER_REVOKED";

  // Access is gone (live query or the sync engine said so): delete this workspace's replica,
  // which waits for the provider to release its lock, and leave. `/` re-reads `listMyWorkspaces`,
  // which no longer lists a suspended or removed workspace.
  const leaveRevoked = useCallback(() => {
    if (userId !== null) {
      void wipeRevokedWorkspace({ deploymentUrl: env.VITE_CONVEX_URL, userId, workspaceId });
    }
    void navigate({ to: "/" });
  }, [userId, workspaceId, navigate]);

  useEffect(() => {
    // A cached error from an earlier visit is not a revocation until the refetch confirms it.
    if (revoked && !details.isFetching && !teams.isFetching) leaveRevoked();
  }, [revoked, details.isFetching, teams.isFetching, leaveRevoked]);

  return (
    // Keyed by workspace: switching workspaces builds a new replica and engine, never mixes rows.
    <SyncProvider
      key={workspaceId}
      workspaceId={workspaceId}
      userId={userId}
      onRevoked={leaveRevoked}
    >
      <CommandRegistryProvider>
        <AppShell
          sidebar={
            docsLocation === null ? (
              <WorkspaceSidebar
                slug={slug}
                workspaceId={workspaceId}
                workspaceName={details.data?.name ?? slug}
                isAdmin={role === "owner" || role === "admin"}
              />
            ) : (
              <DocsSidebar
                slug={slug}
                workspaceId={workspaceId}
                {...(docsLocation.teamKey === undefined ? {} : { teamKey: docsLocation.teamKey })}
              />
            )
          }
        >
          <Outlet />
        </AppShell>
        <WorkspaceCommandMenu slug={slug} workspaceId={workspaceId} />
      </CommandRegistryProvider>
    </SyncProvider>
  );
}
