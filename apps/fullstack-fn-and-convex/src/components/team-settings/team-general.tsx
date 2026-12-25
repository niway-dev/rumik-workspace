import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { TeamGeneralSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaRows } from "@rumik/sync-react";

import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";
import { errorData, errorMessage } from "@/lib/convex-errors";

/** A team's General page: reads the description and the workspace's zone, and saves each field. */
export function TeamGeneral({ slug, workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  const { teamId } = team;
  const navigate = useNavigate();
  const updateTeam = useMutation(api.teams.updateTeam);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  const rows = useReplicaRows("teams");
  const stored = rows?.find((row) => row.id === teamId)?.data.description;
  const workspaceDetails = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const storedWorkspaceZone = useReplicaRows("workspaces")?.[0]?.data.timezone;
  const workspaceTimezone =
    typeof workspaceDetails.data?.timezone === "string" && workspaceDetails.data.timezone !== ""
      ? workspaceDetails.data.timezone
      : typeof storedWorkspaceZone === "string" && storedWorkspaceZone !== ""
        ? storedWorkspaceZone
        : "UTC";

  /**
   * `null` once stored, else why not. A field that shows its own refusal (`inline`) gets one about
   * itself back without a toast; anything else is a toast.
   */
  const save = async (
    patch: { name?: string; key?: string; description?: string; timezone?: string | null },
    success: string,
    { inline = true }: { inline?: boolean } = {},
  ): Promise<string | null> => {
    try {
      await updateTeam({ workspaceId, teamId, ...patch });
      toast.success(success);
      return null;
    } catch (error) {
      const message = errorMessage(error);
      if (!inline || errorData(error)?.field === undefined) toast.error(message);
      return message;
    }
  };

  return (
    <TeamGeneralSettings
      teamName={team.name}
      teamKey={team.key}
      description={typeof stored === "string" ? stored : ""}
      timezone={team.timezone}
      workspaceTimezone={workspaceTimezone}
      deviceZone={deviceZone}
      canRead={canRead}
      canManage={canManage}
      onSaveName={(name) => save({ name }, "Team updated")}
      onSaveKey={async (key) => {
        const refused = await save({ key }, "Team updated");
        // The key is in the address: move to the new one, on the same page.
        if (refused === null) {
          await navigate({
            to: "/w/$slug/team/$teamKey/settings",
            params: { slug, teamKey: key },
            replace: true,
          });
        }
        return refused;
      }}
      onSaveDescription={(description) => save({ description }, "Description updated")}
      // The zone picker has no place for a message.
      onZoneChange={(timezone) => void save({ timezone }, "Time zone updated", { inline: false })}
    />
  );
}
