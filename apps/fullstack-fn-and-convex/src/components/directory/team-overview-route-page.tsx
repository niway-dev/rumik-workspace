import { convexQuery } from "@convex-dev/react-query";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useEffect, useRef } from "react";
import { TeamOverviewPage } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useTeamOverview, type SharedOutGrant } from "@rumik/sync-react";

import { Notice } from "@/components/page";
import { useOnline } from "@/lib/docs/use-online";
import { useDirectoryAction, useWorkspaceAgents } from "./directory-support";

/** See `docs/features/workspace-and-teams.md` (team overview, "shared out"). */
function useSharedOut(workspaceId: string, teamId: string | undefined, docIds: readonly string[]) {
  const online = useOnline();
  const whole = useQuery({
    ...convexQuery(
      api.docGrants.listSharedOut,
      online && teamId !== undefined ? { workspaceId, teamId } : "skip",
    ),
    retry: false,
    meta: { quietError: true },
  });
  const failed = whole.isError || (whole.data === undefined && whole.errorUpdateCount > 0);
  const loggedTeam = useRef<string>(undefined);
  useEffect(() => {
    if (teamId === undefined || !whole.error || loggedTeam.current === teamId) return;
    loggedTeam.current = teamId;
    console.warn("[team] docGrants:listSharedOut failed, asking per doc", whole.error);
  }, [teamId, whole.error]);
  const byDoc = useQueries({
    queries: (online && failed ? docIds : []).map((docId) =>
      convexQuery(api.docGrants.listDocGrants, { workspaceId, docId }),
    ),
  });
  if (!online) return undefined;
  if (teamId === undefined) return [];
  if (!failed) return whole.data;
  if (byDoc.some((answer) => answer.data === undefined && !answer.isError)) return undefined;
  return byDoc.flatMap((answer, index): SharedOutGrant[] =>
    (answer.data ?? []).map((grant) => ({
      docId: docIds[index] ?? grant.docId,
      granteeTeamId: grant.granteeTeamId,
      role: grant.role,
    })),
  );
}

/** A team's overview page of the web app: the shared page, fed by the replica and the live queries. */
export function TeamOverviewRoutePage(props: {
  slug: string;
  workspaceId: string;
  teamKey: string;
}) {
  const { slug, workspaceId, teamKey } = props;
  const navigate = useNavigate();
  const runAction = useDirectoryAction();
  const agents = useWorkspaceAgents(workspaceId);
  const first = useTeamOverview({ teamKey }, { agents });
  const docIds = first.state === "ready" && first.work.state === "ready" ? first.work.docIds : [];
  const teamId = first.state === "ready" && docIds.length > 0 ? first.team.id : undefined;
  const sharedOut = useSharedOut(workspaceId, teamId, docIds);
  const overview = useTeamOverview({ teamKey }, { agents, sharedOut });
  const requests = useQuery(convexQuery(api.joinRequests.listMyJoinRequests, { workspaceId }));
  const requestToJoin = useMutation(api.joinRequests.requestToJoinTeam);
  const cancelRequest = useMutation(api.joinRequests.cancelJoinRequest);
  const addTeamMember = useMutation(api.teams.addTeamMember);
  const removeTeamMember = useMutation(api.teams.removeTeamMember);

  if (overview.state === "syncing") return null;
  if (overview.state === "missing") {
    return (
      <Notice>
        <p>Team not found</p>
      </Notice>
    );
  }
  const { team, viewer } = overview;
  const requestId = (requests.data ?? []).find(
    (request) => request.status === "pending" && request.teamId === team.id,
  )?.requestId;

  return (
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
        void runAction(() =>
          addTeamMember({ workspaceId, teamId: team.id, memberId: viewer.memberId }),
        )
      }
      onRequestToJoin={() => void runAction(() => requestToJoin({ workspaceId, teamId: team.id }))}
      onCancelRequest={() => {
        if (requestId !== undefined)
          void runAction(() => cancelRequest({ workspaceId, requestId }));
      }}
      onLeave={() =>
        void runAction(() =>
          removeTeamMember({ workspaceId, teamId: team.id, memberId: viewer.memberId }),
        )
      }
      onOpenSettings={() =>
        void navigate({ to: "/w/$slug/team/$teamKey/settings", params: { slug, teamKey } })
      }
      onOpenIssues={() =>
        void navigate({
          to: "/w/$slug/team/$teamKey/issues",
          params: { slug, teamKey },
          search: { layout: "board", peek: undefined },
        })
      }
      onOpenDoc={(docId) =>
        void navigate({
          to: "/w/$slug/team/$teamKey/docs",
          params: { slug, teamKey },
          search: { doc: docId, tab: "editor" },
        })
      }
    />
  );
}
