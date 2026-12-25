import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { useAutoStartOnBranchCopy } from "@rumik/sync-react";
import { Button, IssuesWorkspaceSettings, SettingsGroup, SettingsRow, Switch } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { pageText, settingText } from "@/lib/settings/settings-text";
import type { WorkspaceRole } from "@/hooks/use-workspace";

type Props = { workspaceId: string; canEdit: boolean };

function WorkspaceGroup({ workspaceId, canEdit }: Props) {
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const update = useMutation(api.workspaces.updateWorkspace);

  /** `null` once stored; a refusal of the field itself goes back to it, anything else is a toast. */
  const saveTemplate = async (branchNameTemplate: string | null): Promise<string | null> => {
    try {
      await update({ workspaceId, branchNameTemplate });
      toast.success("Workspace settings saved");
      return null;
    } catch (error) {
      const data = errorData(error);
      if (data?.field === undefined) toast.error(errorMessage(error));
      return data?.code === "VALIDATION" ? data.message : errorMessage(error);
    }
  };

  return (
    <IssuesWorkspaceSettings
      details={details.data}
      failed={details.isError}
      onRetry={() => void details.refetch()}
      canEdit={canEdit}
      onSaveTemplate={saveTemplate}
    />
  );
}

/** One link per team the member can open: admins every team, members their own. */
function TeamWorkflowRow({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const text = settingText("team-workflow-links");
  const mine = teams.data?.filter((team) => isAdmin || team.isMember);
  return (
    <SettingsRow
      settingId="team-workflow-links"
      label={text.label}
      hint={mine?.length === 0 ? "You are not in a team yet." : text.hint}
    >
      {mine?.map((team) => (
        <Button
          key={team.teamId}
          variant="outline"
          size="sm"
          render={
            <Link
              to="/w/$slug/team/$teamKey/settings/statuses"
              params={{ slug, teamKey: team.key }}
            />
          }
        >
          {team.name}
        </Button>
      ))}
    </SettingsRow>
  );
}

/** What the member does with issues, then what the workspace does. */
export function IssuesSettingsPage({
  slug,
  workspaceId,
  role,
}: {
  slug: string;
  workspaceId: string;
  role: WorkspaceRole;
}) {
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const startText = settingText("start-on-branch-copy");
  const canEdit = role !== "member";
  return (
    <WebSettingsPage
      page="issues"
      {...(canEdit
        ? {}
        : {
            description: `${pageText("issues").description} Only owners and admins can change the workspace’s values.`,
          })}
    >
      <SettingsGroup title="For you" scope="account">
        <SettingsRow settingId="start-on-branch-copy" label={startText.label} hint={startText.hint}>
          <Switch
            aria-label={startText.label}
            checked={autoStart}
            onCheckedChange={(checked) => setAutoStart(checked)}
          />
        </SettingsRow>
      </SettingsGroup>
      <WorkspaceGroup workspaceId={workspaceId} canEdit={canEdit} />
      <SettingsGroup title="Set by each team" scope="workspace">
        <TeamWorkflowRow slug={slug} workspaceId={workspaceId} isAdmin={canEdit} />
      </SettingsGroup>
    </WebSettingsPage>
  );
}
