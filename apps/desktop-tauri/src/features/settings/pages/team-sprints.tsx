import { useTeamSprints } from "@rumik/sync-react";
import { Button, TeamSprintsSettings } from "@rumik/web-ui";
import { DesktopSprintsPanel } from "@/features/sprints/desktop-sprints-screen";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import type { TeamPageProps } from "./team-frame";
import { useTeamSettingsCopy } from "./team-settings-copy";

/** A team's Sprints page. The zone that closes a sprint is set on the team's General page. */
export function DesktopTeamSprints({
  workspaceId,
  team,
  canManage,
  isMember,
  open,
}: TeamPageProps & { open(location: DesktopLocation): void }) {
  const copy = useTeamSettingsCopy();
  const { zone } = useTeamSprints(team.id);
  return (
    <TeamSprintsSettings
      teamName={team.name}
      isMember={isMember}
      zone={zone}
      zoneAction={
        canManage ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => open({ kind: "settings", page: "team-general", teamId: team.id })}
          >
            {copy.changeZone}
          </Button>
        ) : null
      }
      copy={copy.sprints}
    >
      <DesktopSprintsPanel
        workspaceId={workspaceId}
        teamId={team.id}
        canManage={canManage}
        hideZone
      />
    </TeamSprintsSettings>
  );
}
