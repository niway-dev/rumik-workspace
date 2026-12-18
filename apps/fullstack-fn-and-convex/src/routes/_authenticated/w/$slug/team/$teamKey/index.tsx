import { createFileRoute } from "@tanstack/react-router";

import { TeamOverviewRoutePage } from "@/components/directory/team-overview-route-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/")({
  component: TeamOverviewRoute,
});

function TeamOverviewRoute() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamOverviewRoutePage slug={slug} workspaceId={workspace.workspaceId} teamKey={teamKey} />
  );
}
