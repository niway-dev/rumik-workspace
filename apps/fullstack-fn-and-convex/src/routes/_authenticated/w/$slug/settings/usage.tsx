import { createFileRoute } from "@tanstack/react-router";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { UsageSettings } from "@/components/usage/usage-settings";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/usage")({
  component: UsagePage,
});

function UsagePage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <WebSettingsPage page="usage">
      <UsageSettings
        key={workspace.workspaceId}
        slug={slug}
        workspaceId={workspace.workspaceId}
        isAdmin={workspace.role === "owner" || workspace.role === "admin"}
      />
    </WebSettingsPage>
  );
}
