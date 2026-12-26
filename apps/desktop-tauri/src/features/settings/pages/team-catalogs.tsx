import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import type { StatusCategory } from "@rumik/domain/views";
import { useReplicaRows, useScopeReady } from "@rumik/sync-react";
import {
  SettingsNote,
  TeamLabelsSettings,
  TeamProjectsSettings,
  TeamStatusesSettings,
} from "@rumik/web-ui";
import { useLiveQueryState } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { SettingsFrame, useSettingsWrites, type TeamPageProps } from "./team-frame";

const CATALOGS = {
  statuses: api.statuses.listStatuses,
  labels: api.labels.listLabels,
  projects: api.projects.listProjects,
} as const;

/**
 * A team's statuses, labels or projects. The replica holds them for the viewer's own teams, so
 * they read offline; for another team (an admin's view) they come from the server.
 */
function useCatalog(
  table: keyof typeof CATALOGS,
  { workspaceId, team }: Pick<TeamPageProps, "workspaceId" | "team">,
  online: boolean,
) {
  const scope = `team:${team.id}` as const;
  const synced = useScopeReady(scope);
  const local = useReplicaRows(table, { scopeKey: scope });
  const live = useLiveQueryState(
    CATALOGS[table],
    synced === false && online
      ? table === "statuses"
        ? { workspaceId, teamId: team.id }
        : { workspaceId }
      : "skip",
  );
  const rows: Record<string, unknown>[] | undefined =
    synced === true
      ? local?.map((row) => ({ ...row.data, id: row.id }))
      : (live.value as Record<string, unknown>[] | undefined)?.filter(
          (row) => table === "statuses" || row.scopeKey === scope,
        );
  return {
    rows,
    /** Why there is nothing to show: not on this computer and offline, or a refused read. */
    unavailable: synced === false && (!online ? "offline" : live.failed ? "failed" : null),
  } as const;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export function DesktopTeamStatuses(props: TeamPageProps) {
  const { workspaceId, team, canManage } = props;
  const client = useConvexClient();
  const { copy, online, error, run, clear } = useSettingsWrites();
  const { rows, unavailable } = useCatalog("statuses", props, online);
  if (unavailable) {
    return (
      <SettingsNote>{unavailable === "offline" ? copy.offlineRead : copy.loadFailed}</SettingsNote>
    );
  }
  const update = (statusId: string, patch: { name?: string; position?: number }) =>
    run(() =>
      client.mutation(api.statuses.updateStatus, {
        workspaceId,
        operationId: newLogicalId(),
        statusId,
        ...patch,
      }),
    );
  return (
    <SettingsFrame error={error} onDismiss={clear}>
      <TeamStatusesSettings
        teamName={team.name}
        canRead
        canManage={canManage}
        statuses={rows
          ?.filter((row) => row.archivedAt === undefined)
          .map((row) => ({
            id: text(row.id),
            name: text(row.name),
            category: row.category as StatusCategory,
            position: typeof row.position === "number" ? row.position : 0,
          }))}
        onCreate={(name, category) =>
          run(() =>
            client.mutation(api.statuses.createStatus, {
              workspaceId,
              operationId: newLogicalId(),
              teamId: team.id,
              name,
              category,
            }),
          )
        }
        onRename={(statusId, name) => update(statusId, { name })}
        onMove={(statusId, position) => void update(statusId, { position })}
        copy={copy.statuses}
      />
    </SettingsFrame>
  );
}

export function DesktopTeamLabels(props: TeamPageProps) {
  const { workspaceId, team, canManage } = props;
  const client = useConvexClient();
  const { copy, online, error, run, clear } = useSettingsWrites();
  const { rows, unavailable } = useCatalog("labels", props, online);
  if (unavailable) {
    return (
      <SettingsNote>{unavailable === "offline" ? copy.offlineRead : copy.loadFailed}</SettingsNote>
    );
  }
  return (
    <SettingsFrame error={error} onDismiss={clear}>
      <TeamLabelsSettings
        teamName={team.name}
        canRead
        canManage={canManage}
        labels={rows?.map((row) => ({
          id: text(row.id),
          name: text(row.name),
          color: text(row.color),
        }))}
        onCreate={(name, color) =>
          run(() =>
            client.mutation(api.labels.createLabel, {
              workspaceId,
              operationId: newLogicalId(),
              scopeKey: `team:${team.id}`,
              name,
              color,
            }),
          )
        }
        onUpdate={(labelId, patch) =>
          run(() =>
            client.mutation(api.labels.updateLabel, {
              workspaceId,
              operationId: newLogicalId(),
              labelId,
              ...patch,
            }),
          )
        }
        copy={copy.labels}
      />
    </SettingsFrame>
  );
}

export function DesktopTeamProjects(props: TeamPageProps) {
  const { workspaceId, team, canManage, isMember } = props;
  const client = useConvexClient();
  const { copy, online, error, run, clear } = useSettingsWrites();
  const { rows, unavailable } = useCatalog("projects", props, online);
  if (unavailable) {
    return (
      <SettingsNote>{unavailable === "offline" ? copy.offlineRead : copy.loadFailed}</SettingsNote>
    );
  }
  return (
    <SettingsFrame error={error} onDismiss={clear}>
      <TeamProjectsSettings
        teamName={team.name}
        canRead
        canManage={canManage && isMember}
        projects={rows?.map((row) => ({
          id: text(row.id),
          name: text(row.name),
          ...(typeof row.icon === "string" ? { icon: row.icon } : {}),
          ...(typeof row.color === "string" ? { color: row.color } : {}),
        }))}
        onCreate={(project) =>
          run(() =>
            client.mutation(api.projects.createProject, {
              workspaceId,
              operationId: newLogicalId(),
              scopeKey: `team:${team.id}`,
              ...project,
            }),
          )
        }
        onUpdate={(projectId, patch) =>
          run(() =>
            client.mutation(api.projects.updateProject, {
              workspaceId,
              operationId: newLogicalId(),
              projectId,
              ...patch,
            }),
          )
        }
        copy={copy.projects}
      />
    </SettingsFrame>
  );
}
