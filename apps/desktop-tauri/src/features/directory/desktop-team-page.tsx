import { TeamOverviewPage } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useTeamOverview } from "@rumik/sync-react";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import {
  ActionError,
  useAction,
  useIsOnline,
  useSharedOut,
  useWorkspaceAgents,
} from "./directory-support";

/**
 * A team's overview page of the desktop: the shared page, fed by the replica and the live reads.
 * The team's settings (members, requests, labels) are web screens: a lead or an admin opens them
 * in the browser, as Agents and Preferences are.
 */
export function DesktopTeamPage({
  workspaceId,
  teamId,
  onOpenIssues,
  onOpenDoc,
  onOpenSettings,
}: {
  workspaceId: string;
  teamId: string;
  onOpenIssues: (teamId: string) => void;
  onOpenDoc: (teamId: string, docId: string) => void;
  /** Opens the team's settings on the web; absent when the page cannot name the address. */
  onOpenSettings?: (teamKey: string) => void;
}) {
  const client = useConvexClient();
  const online = useIsOnline();
  const agents = useWorkspaceAgents(workspaceId);
  // The first read names the team's docs; the second adds the grants of those docs.
  const first = useTeamOverview({ teamId }, { agents });
  const docIds = first.state === "ready" && first.work.state === "ready" ? first.work.docIds : [];
  const sharedOut = useSharedOut(workspaceId, docIds);
  const overview = useTeamOverview({ teamId }, { agents, sharedOut });
  const requests = useLiveQuery(
    api.joinRequests.listMyJoinRequests,
    online ? { workspaceId } : "skip",
  );
  const { error, run } = useAction();

  if (overview.state === "syncing") return null;
  if (overview.state === "missing") {
    return <p style={{ margin: 0, padding: 24 }}>Team not found</p>;
  }
  const { team, viewer } = overview;
  const requestId = (requests ?? []).find(
    (request) => request.status === "pending" && request.teamId === team.id,
  )?.requestId;

  return (
    <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0 }}>
      <ActionError message={error} />
      <TeamOverviewPage
        team={team}
        view={overview.view}
        viewer={{ isLead: viewer.isLead, isAdmin: viewer.isAdmin }}
        leads={overview.leads}
        members={overview.members}
        agentsState={overview.agentsState}
        agents={overview.agents}
        work={overview.work}
        requested={requestId !== undefined}
        onJoin={() =>
          void run(() =>
            client.mutation(api.teams.addTeamMember, {
              workspaceId,
              teamId: team.id,
              memberId: viewer.memberId,
            }),
          )
        }
        onRequestToJoin={() =>
          void run(() =>
            client.mutation(api.joinRequests.requestToJoinTeam, { workspaceId, teamId: team.id }),
          )
        }
        onCancelRequest={() => {
          if (requestId !== undefined) {
            void run(() =>
              client.mutation(api.joinRequests.cancelJoinRequest, { workspaceId, requestId }),
            );
          }
        }}
        onLeave={() =>
          void run(() =>
            client.mutation(api.teams.removeTeamMember, {
              workspaceId,
              teamId: team.id,
              memberId: viewer.memberId,
            }),
          )
        }
        {...(onOpenSettings === undefined
          ? {}
          : { onOpenSettings: () => onOpenSettings(team.key) })}
        // An admin outside the team has no warm scope for it on this device, and the desktop's
        // issues screen reads only warm scopes, so the link would open a "no access" tab.
        {...(overview.view === "admin-outside"
          ? {}
          : { onOpenIssues: () => onOpenIssues(team.id) })}
        onOpenDoc={(docId) => onOpenDoc(team.id, docId)}
      />
    </div>
  );
}
