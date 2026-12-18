import { createFileRoute } from "@tanstack/react-router";

import { MembersSettingsPage } from "@/components/directory/members-settings-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/members")({
  component: MembersPage,
});

function MembersPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <MembersSettingsPage
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
    />
  );
}
