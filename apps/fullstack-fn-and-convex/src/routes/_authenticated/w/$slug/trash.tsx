import { createFileRoute } from "@tanstack/react-router";

import { TrashScreen } from "@/components/trash/trash-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/trash")({
  component: WorkspaceTrashPage,
});

function WorkspaceTrashPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <TrashScreen workspaceId={workspace.workspaceId} />;
}
