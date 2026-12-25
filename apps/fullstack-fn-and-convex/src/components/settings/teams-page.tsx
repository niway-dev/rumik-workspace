import { useState } from "react";
import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button, NewTeamDialog, TeamsSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";

import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { errorData, errorMessage } from "@/lib/convex-errors";

/** The workspace's teams. Admins see every team and can add one; members see the ones they are in. */
export function TeamsSettingsPage({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const createTeam = useMutation(api.teams.createTeam);
  const [creating, setCreating] = useState(false);
  // Leads and head counts come from the replica's roster, as on the Workspace page.
  const directory = useWorkspaceDirectory({ agents: undefined });
  const roster = new Map(
    directory.state === "ready" ? directory.teams.map((team) => [team.id, team]) : [],
  );

  const create = async (name: string, key: string) => {
    try {
      await createTeam({ workspaceId, name, key });
      toast.success("Team created");
      return null;
    } catch (error) {
      const data = errorData(error);
      if (data?.field === "name" || data?.field === "key") {
        return { [data.field]: errorMessage(error) };
      }
      toast.error(errorMessage(error));
      return {};
    }
  };

  return (
    <WebSettingsPage
      page="teams"
      {...(isAdmin
        ? {
            action: (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden />
                New team
              </Button>
            ),
          }
        : {})}
    >
      <TeamsSettings
        isAdmin={isAdmin}
        teams={teams.data
          ?.filter((team) => isAdmin || team.isMember)
          .map((team) => {
            const entry = roster.get(team.teamId);
            return {
              id: team.teamId,
              key: team.key,
              name: team.name,
              leads: entry?.leads.map((lead) => lead.displayName).join(", ") ?? "",
              members: entry?.memberCount,
            };
          })}
        renderTeamLink={(team, props) => (
          <Link
            {...props}
            to="/w/$slug/team/$teamKey/settings"
            params={{ slug, teamKey: team.key }}
          />
        )}
        renderWorkspaceLink={(props) => (
          <Link {...props} to="/w/$slug/workspace" params={{ slug }} hash="teams" />
        )}
      />
      {creating ? <NewTeamDialog onCreate={create} onClose={() => setCreating(false)} /> : null}
    </WebSettingsPage>
  );
}
