import { createFileRoute, useLocation } from "@tanstack/react-router";

import { AgentsSettings } from "@/components/agents/agents-settings";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/agents")({
  component: AgentsPage,
});

function AgentsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  const hash = useLocation({ select: (location) => location.hash });
  const key = useLocation({ select: (location) => location.state.__TSR_key });
  if (workspace.status !== "ready") return null;
  return (
    <AgentsSettings
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
      target={hash === "" ? null : hash}
      targetKey={key}
    />
  );
}
