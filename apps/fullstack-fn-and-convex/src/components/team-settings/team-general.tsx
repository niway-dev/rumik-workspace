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
import { attempt, saveField } from "@/lib/attempt";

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

  const update = async (
    patch: { name?: string; key?: string; description?: string; timezone?: string | null },
    success: string,
  ) => {
    await updateTeam({ workspaceId, teamId, ...patch });
    toast.success(success);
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
      onSaveName={(name) => saveField("name", () => update({ name }, "Team updated"))}
      onSaveKey={async (key) => {
        const refused = await saveField("key", () => update({ key }, "Team updated"));
        if (refused === null) {
          await navigate({
            to: "/w/$slug/team/$teamKey/settings",
            params: { slug, teamKey: key },
            replace: true,
          });
        }
        return refused;
      }}
      onSaveDescription={(description) =>
        saveField("description", () => update({ description }, "Description updated"))
      }
      onZoneChange={(timezone) => void attempt(() => update({ timezone }, "Time zone updated"))}
    />
  );
}
