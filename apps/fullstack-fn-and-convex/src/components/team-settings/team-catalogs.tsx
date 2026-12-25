import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { TeamLabelsSettings, TeamProjectsSettings, TeamStatusesSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";

import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";
import { attempt } from "@/lib/attempt";

/*
 * The team's Statuses, Labels and Projects pages: each reads its catalog, writes what the shared
 * view asks for and says what was refused.
 */

export function TeamStatuses({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  const { teamId } = team;
  const statuses = useQuery(
    convexQuery(api.statuses.listStatuses, canRead ? { teamId, workspaceId } : "skip"),
  );
  const createStatus = useMutation(api.statuses.createStatus);
  const updateStatus = useMutation(api.statuses.updateStatus);
  const update = (statusId: string, patch: { name?: string; position?: number }) =>
    attempt(() => updateStatus({ operationId: newLogicalId(), workspaceId, statusId, ...patch }));

  return (
    <TeamStatusesSettings
      teamName={team.name}
      canRead={canRead}
      canManage={canManage}
      statuses={statuses.data}
      onCreate={(name, category) =>
        attempt(() =>
          createStatus({
            operationId: newLogicalId(),
            workspaceId,
            teamId,
            name,
            category,
          }),
        )
      }
      onRename={(statusId, name) => update(statusId, { name })}
      onMove={(statusId, position) => void update(statusId, { position })}
    />
  );
}

export function TeamLabels({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  const labels = useQuery(convexQuery(api.labels.listLabels, canRead ? { workspaceId } : "skip"));
  const createLabel = useMutation(api.labels.createLabel);
  const updateLabel = useMutation(api.labels.updateLabel);
  const scope = scopeKey.team(team.teamId);

  return (
    <TeamLabelsSettings
      teamName={team.name}
      canRead={canRead}
      canManage={canManage}
      labels={labels.data?.filter((row) => row.scopeKey === scope)}
      onCreate={(name, color) =>
        attempt(() =>
          createLabel({
            operationId: newLogicalId(),
            workspaceId,
            scopeKey: scope,
            name,
            color,
          }),
        )
      }
      onUpdate={(labelId, patch) =>
        attempt(() => updateLabel({ operationId: newLogicalId(), workspaceId, labelId, ...patch }))
      }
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
  const projects = useQuery(
    convexQuery(api.projects.listProjects, canRead ? { workspaceId } : "skip"),
  );
  const createProject = useMutation(api.projects.createProject);
  const updateProject = useMutation(api.projects.updateProject);
  const scope = scopeKey.team(team.teamId);

  return (
    <TeamProjectsSettings
      teamName={team.name}
      canRead={canRead}
      // Team projects need team membership: an admin outside the team reads them only.
      canManage={canManage && isMember}
      projects={projects.data?.filter((row) => row.scopeKey === scope)}
      onCreate={(name) =>
        attempt(() =>
          createProject({ operationId: newLogicalId(), workspaceId, scopeKey: scope, name }),
        )
      }
      onRename={(projectId, name) =>
        attempt(() => updateProject({ operationId: newLogicalId(), workspaceId, projectId, name }))
      }
    />
  );
}
