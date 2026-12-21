import { createFileRoute } from "@tanstack/react-router";

import { InboxScreen } from "@/components/inbox/inbox-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/inbox")({
  component: WorkspaceInbox,
});

function WorkspaceInbox() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <InboxScreen slug={slug} />;
}
