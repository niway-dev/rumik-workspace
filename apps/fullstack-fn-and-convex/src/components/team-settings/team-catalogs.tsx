import { TeamGitHubSection } from "@/components/github/team-github-section";
import { Muted } from "@/components/page";
import { LabelsSection } from "@/components/team-settings/labels-section";
import { ProjectsSection } from "@/components/team-settings/projects-section";
import { StatusesSection } from "@/components/team-settings/statuses-section";
import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";

/*
 * The team's Statuses, Labels, Projects and GitHub pages. Each still draws the section it was on
 * the single team settings page; only the address and the permissions are new here.
 */

export function TeamStatuses({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  return (
    <StatusesSection
      workspaceId={workspaceId}
      teamId={team.teamId}
      canManage={canManage}
      canRead={canRead}
    />
  );
}

export function TeamLabels({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  return (
    <LabelsSection
      workspaceId={workspaceId}
      teamId={team.teamId}
      canManage={canManage}
      canRead={canRead}
    />
  );
}

export function TeamProjects({
  workspaceId,
  team,
  canManage,
  canRead,
  isMember,
}: TeamSettingsContext) {
  return (
    <ProjectsSection
      workspaceId={workspaceId}
      teamId={team.teamId}
      // Team projects need team membership: an admin outside the team reads them only.
      canManage={canManage && isMember}
      canRead={canRead}
    />
  );
}

export function TeamGitHub({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  // The section draws nothing without read access, which on a page of its own reads as broken.
  if (!canRead) return <Muted>Join this team to see its repositories.</Muted>;
  return (
    <TeamGitHubSection
      workspaceId={workspaceId}
      teamId={team.teamId}
      canManage={canManage}
      canRead={canRead}
    />
  );
}
