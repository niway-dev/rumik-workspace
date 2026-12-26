import { Link } from "@tanstack/react-router";
import { useTeamSprints } from "@rumik/sync-react";
import { Button, TeamSprintsSettings } from "@rumik/web-ui";

import { TeamSprintsPanel } from "@/components/sprints/sprints-screen";
import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";

/** A team's Sprints page. The zone that closes a sprint is set on the team's General page. */
export function TeamSprints({ slug, workspaceId, team, canManage, isMember }: TeamSettingsContext) {
  const { zone } = useTeamSprints(team.teamId);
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
            render={
              <Link
                to="/w/$slug/team/$teamKey/settings"
                params={{ slug, teamKey: team.key }}
                hash="team-time-zone"
              />
            }
          >
            Change time zone
          </Button>
        ) : null
      }
    >
      <TeamSprintsPanel
        workspaceId={workspaceId}
        teamId={team.teamId}
        canManage={canManage}
        hideZone
      />
    </TeamSprintsSettings>
  );
}
