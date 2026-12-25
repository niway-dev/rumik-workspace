import { createFileRoute } from "@tanstack/react-router";

import { TeamsSettingsPage } from "@/components/settings/teams-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/teams")({
  component: TeamsRoute,
});

function TeamsRoute() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamsSettingsPage
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role !== "member"}
    />
  );
}
