import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@rumik/web-ui";

import { PageBody } from "@/components/page";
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
    <>
      <PageHeader title="Usage & Quotas" />
      <PageBody>
        <UsageSettings
          key={workspace.workspaceId}
          slug={slug}
          workspaceId={workspace.workspaceId}
          isAdmin={workspace.role === "owner" || workspace.role === "admin"}
        />
      </PageBody>
    </>
  );
}
