import { createFileRoute } from "@tanstack/react-router";

import { HomeScreen } from "@/components/home/home-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/")({
  component: WorkspaceHome,
});

function WorkspaceHome() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <HomeScreen
      slug={slug}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role === "owner" || workspace.role === "admin"}
    />
  );
}
