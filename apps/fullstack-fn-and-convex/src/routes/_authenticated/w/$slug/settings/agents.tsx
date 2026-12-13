import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@rumik/web-ui";

import { AgentsSettings } from "@/components/agents/agents-settings";
import { PageBody, Section } from "@/components/page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/agents")({
  component: AgentsPage,
});

function AgentsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <>
      <PageHeader title="Agents" />
      <PageBody>
        <Section title="Your agents">
          <AgentsSettings key={workspace.workspaceId} workspaceId={workspace.workspaceId} />
        </Section>
      </PageBody>
    </>
  );
}
