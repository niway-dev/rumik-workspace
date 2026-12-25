import { createFileRoute, useLocation } from "@tanstack/react-router";

import { MembersSettingsPage } from "@/components/directory/members-settings-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/members")({
  component: MembersPage,
});

function MembersPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  const hash = useLocation({ select: (location) => location.hash });
  const key = useLocation({ select: (location) => location.state.__TSR_key });
  if (workspace.status !== "ready") return null;
  return (
    <MembersSettingsPage
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
      target={hash === "" ? null : hash}
      targetKey={key}
    />
  );
}
