import { createFileRoute } from "@tanstack/react-router";

import { IssuesSettingsPage } from "@/components/settings/issues-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/issues")({
  component: IssuesRoute,
});

function IssuesRoute() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <IssuesSettingsPage
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
    />
  );
}
