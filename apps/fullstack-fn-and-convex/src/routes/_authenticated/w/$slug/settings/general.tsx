import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Button, PageHeader } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { Notice, PageBody } from "@/components/page";
import { GeneralSettingsForm } from "@/components/workspace-settings/general-settings-form";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/general")({
  component: GeneralSettingsPage,
});

function GeneralSettingsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <GeneralSettingsLoader
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
      canEdit={workspace.role !== "member"}
    />
  );
}

function GeneralSettingsLoader({
  workspaceId,
  canEdit,
}: {
  workspaceId: string;
  canEdit: boolean;
}) {
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));

  if (details.isError) {
    return (
      <>
        <PageHeader title="General settings" />
        <Notice>
          <p>Could not load workspace settings.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void details.refetch()}>
            Try again
          </Button>
        </Notice>
      </>
    );
  }

  if (details.data === undefined) {
    return (
      <>
        <PageHeader title="General settings" />
        <Loader />
      </>
    );
  }

  return (
    <>
      <PageHeader title="General settings" />
      <PageBody>
        <GeneralSettingsForm workspaceId={workspaceId} canEdit={canEdit} workspace={details.data} />
      </PageBody>
    </>
  );
}
