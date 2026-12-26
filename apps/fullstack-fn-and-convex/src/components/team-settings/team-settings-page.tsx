import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { TeamSettingsPageId } from "@rumik/web-ui";

import { Notice } from "@/components/page";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";

export type TeamSettingsContext = {
  slug: string;
  workspaceId: string;
  team: { teamId: string; name: string; key: string; timezone: string | null };
  /** An admin of the workspace or a lead of the team. */
  canManage: boolean;
  /** An admin of the workspace or a member of the team. */
  canRead: boolean;
  isMember: boolean;
};

/**
 * The frame of every team settings page: finds the team in the address and works out what the
 * viewer may do there, as the server would.
 */
export function TeamSettingsPage({
  slug,
  teamKey,
  page,
  children,
}: {
  slug: string;
  teamKey: string;
  page: TeamSettingsPageId;
  children(context: TeamSettingsContext): ReactNode;
}) {
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamLoader
      slug={slug}
      teamKey={teamKey}
      page={page}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role !== "member"}
    >
      {children}
    </TeamLoader>
  );
}

function TeamLoader({
  slug,
  teamKey,
  page,
  workspaceId,
  isAdmin,
  children,
}: {
  slug: string;
  teamKey: string;
  page: TeamSettingsPageId;
  workspaceId: string;
  isAdmin: boolean;
  children(context: TeamSettingsContext): ReactNode;
}) {
  // General renames the key, and the list reflects it before the address moves.
  const team = useTeamByKey(workspaceId, teamKey, { followRename: true });
  if (team.status === "loading") return null;
  if (team.status === "missing") {
    return (
      <Notice>
        <p>Team not found</p>
        <Link to="/w/$slug/workspace" params={{ slug }} hash="teams">
          Teams
        </Link>
      </Notice>
    );
  }
  return (
    <WebSettingsPage key={team.teamId} page={page} team={team.name}>
      {children({
        slug,
        workspaceId,
        team: {
          teamId: team.teamId,
          name: team.name,
          key: team.key,
          timezone: team.timezone ?? null,
        },
        canManage: isAdmin || team.myRole === "lead",
        canRead: isAdmin || team.isMember,
        isMember: team.isMember,
      })}
    </WebSettingsPage>
  );
}
