import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceDirectoryPage } from "@/components/directory/workspace-directory-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/workspace")({
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <WorkspaceDirectoryPage slug={slug} workspaceId={workspace.workspaceId} />;
}
