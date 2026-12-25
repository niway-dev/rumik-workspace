import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Button, SettingsRow } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { GeneralSettingsForm } from "@/components/workspace-settings/general-settings-form";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { pageText } from "@/lib/settings/settings-text";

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

  return (
    <WebSettingsPage
      page="general"
      {...(canEdit
        ? {}
        : {
            description: `${pageText("general").description} Only owners and admins can change them.`,
          })}
    >
      {details.isError ? (
        <SettingsRow label="Could not load workspace settings.">
          <Button type="button" variant="outline" size="sm" onClick={() => void details.refetch()}>
            Try again
          </Button>
        </SettingsRow>
      ) : details.data === undefined ? (
        <Loader />
      ) : (
        <GeneralSettingsForm workspaceId={workspaceId} canEdit={canEdit} workspace={details.data} />
      )}
    </WebSettingsPage>
  );
}
