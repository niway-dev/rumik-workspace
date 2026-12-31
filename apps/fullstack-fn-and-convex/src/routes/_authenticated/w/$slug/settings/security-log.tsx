import { createFileRoute } from "@tanstack/react-router";
import { SecurityLogSettings } from "@/components/security-log/security-log-settings";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/security-log")({
  component: SecurityLogPage,
});

function SecurityLogPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <WebSettingsPage page="security-log">
      <SecurityLogSettings
        key={workspace.workspaceId}
        workspaceId={workspace.workspaceId}
        isAdmin={workspace.role === "owner" || workspace.role === "admin"}
      />
    </WebSettingsPage>
  );
}
