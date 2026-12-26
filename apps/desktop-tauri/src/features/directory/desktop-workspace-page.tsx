import { WorkspacePage } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { ActionError, useAction, useIsOnline, useWorkspaceAgents } from "./directory-support";
import { useMembersCapabilities } from "./members-copy";

/**
 * The Workspace page of the desktop: the shared page, fed by the replica (members, teams, counts)
 * and the two live reads the replica cannot hold (agents, the viewer's join requests). Writes are
 * live mutations, never outbox items; the replica picks each change up from the feed.
 */
export function DesktopWorkspacePage({
  workspaceId,
  onOpenTeam,
  onOpenMembersSettings,
}: {
  workspaceId: string;
  /** Opens a team's overview by its id. */
  onOpenTeam: (teamId: string) => void;
  /** Present for admins: Settings, where Members lives. */
  onOpenMembersSettings: () => void;
}) {
  const client = useConvexClient();
  const capabilities = useMembersCapabilities();
  const online = useIsOnline();
  const agents = useWorkspaceAgents(workspaceId);
  const directory = useWorkspaceDirectory({ agents });
  const requests = useLiveQuery(
    api.joinRequests.listMyJoinRequests,
    online ? { workspaceId } : "skip",
  );
  const { error, run } = useAction();

  if (directory.state !== "ready") return null;
  const { viewer } = directory;
  const pending = new Map(
    (requests ?? [])
      .filter((request) => request.status === "pending")
      .map((request) => [request.teamId, request.requestId]),
  );

  return (
    <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0 }}>
      <ActionError message={error} />
      <WorkspacePage
        workspaceName={directory.workspace.name}
        description={directory.workspace.description}
        canEditDescription={viewer.isAdmin}
        onSaveDescription={(description) =>
          void run(() =>
            client.mutation(api.workspaces.updateWorkspace, { workspaceId, description }),
          )
        }
        counts={directory.counts}
        members={directory.members.map((member) => ({
          id: member.id,
          displayName: member.displayName,
          role: member.role,
          status: member.status,
          isYou: member.isYou,
          teams: member.teams.map((team) => ({ id: team.id, key: team.key })),
          agents: member.agents,
        }))}
        teams={directory.teams.map((team) => ({
          id: team.id,
          key: team.key,
          name: team.name,
          leads: team.leads,
          memberCount: team.memberCount,
          join: team.join,
          requested: team.join === "can-request" && pending.has(team.id),
        }))}
        agentsState={directory.agents}
        capabilities={capabilities}
        onOpenTeam={(teamKey) => {
          const team = directory.teams.find((candidate) => candidate.key === teamKey);
          if (team !== undefined) onOpenTeam(team.id);
        }}
        onJoinTeam={(teamId) =>
          void run(() =>
            client.mutation(api.teams.addTeamMember, {
              workspaceId,
              teamId,
              memberId: viewer.memberId,
            }),
          )
        }
        onRequestToJoin={(teamId) =>
          void run(() =>
            client.mutation(api.joinRequests.requestToJoinTeam, { workspaceId, teamId }),
          )
        }
        onCancelRequest={(teamId) => {
          const requestId = pending.get(teamId);
          if (requestId !== undefined) {
            void run(() =>
              client.mutation(api.joinRequests.cancelJoinRequest, { workspaceId, requestId }),
            );
          }
        }}
        {...(viewer.isAdmin ? { onOpenMembersSettings } : {})}
      />
    </div>
  );
}
