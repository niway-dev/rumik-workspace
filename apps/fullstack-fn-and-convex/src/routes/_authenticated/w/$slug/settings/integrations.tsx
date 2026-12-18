import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@rumik/web-ui";

import { IntegrationsSettings } from "@/components/github/integrations-settings";
import { validateGitHubSearch } from "@/components/github/github-search";
import { useGitHubConfirmation } from "@/components/github/use-github-confirmation";
import { PageBody } from "@/components/page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/integrations")({
  validateSearch: validateGitHubSearch,
  component: IntegrationsPage,
});

function IntegrationsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <ConfirmingIntegrations
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
    />
  );
}

function ConfirmingIntegrations(props: {
  slug: string;
  workspaceId: string;
  role: "owner" | "admin" | "member";
}) {
  useGitHubConfirmation(props.workspaceId, Route.useSearch());
  return (
    <>
      <PageHeader title="Integrations" />
      <PageBody>
        <IntegrationsSettings
          workspaceId={props.workspaceId}
          slug={props.slug}
          isOwner={props.role === "owner"}
        />
      </PageBody>
    </>
  );
}
