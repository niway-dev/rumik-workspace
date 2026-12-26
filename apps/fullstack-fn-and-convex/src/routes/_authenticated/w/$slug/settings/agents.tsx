import { createFileRoute } from "@tanstack/react-router";
import { AgentsSettings } from "@/components/agents/agents-settings";
import { Section } from "@/components/page";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/agents")({
  component: AgentsPage,
});

function AgentsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <WebSettingsPage page="agents">
      <Section title="Your agents">
        <AgentsSettings key={workspace.workspaceId} workspaceId={workspace.workspaceId} />
      </Section>
    </WebSettingsPage>
  );
}
