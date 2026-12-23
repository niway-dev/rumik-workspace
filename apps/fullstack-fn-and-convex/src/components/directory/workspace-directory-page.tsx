import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useEffect } from "react";
import { WorkspacePage } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";

import { CAPABILITIES, useDirectoryAction, useWorkspaceAgents } from "./directory-support";

/** Scrolls to the element a `#hash` names, once the page that holds it has rendered. */
function useScrollToHash(ready: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || hash === "") return;
    document.getElementById(hash)?.scrollIntoView({ block: "start" });
  }, [ready, hash]);
}

/** The Workspace page of the web app: the shared page, fed by the replica and the live queries. */
export function WorkspaceDirectoryPage({
  slug,
  workspaceId,
}: {
  slug: string;
  workspaceId: string;
}) {
  const navigate = useNavigate();
  const runAction = useDirectoryAction();
  const agents = useWorkspaceAgents(workspaceId);
  const directory = useWorkspaceDirectory({ agents });
  const requests = useQuery(convexQuery(api.joinRequests.listMyJoinRequests, { workspaceId }));
  const requestToJoin = useMutation(api.joinRequests.requestToJoinTeam);
  const cancelRequest = useMutation(api.joinRequests.cancelJoinRequest);
  const addTeamMember = useMutation(api.teams.addTeamMember);
  const updateWorkspace = useMutation(api.workspaces.updateWorkspace);
  useScrollToHash(directory.state === "ready");

  if (directory.state !== "ready") return null;
  const { viewer } = directory;
  const pending = new Map(
    (requests.data ?? [])
      .filter((request) => request.status === "pending")
      .map((request) => [request.teamId, request.requestId]),
  );

  return (
    <WorkspacePage
      workspaceName={directory.workspace.name}
      description={directory.workspace.description}
      canEditDescription={viewer.isAdmin}
      onSaveDescription={(description) =>
        void runAction(() => updateWorkspace({ workspaceId, description }))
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
      capabilities={CAPABILITIES}
      onOpenTeam={(teamKey) =>
        void navigate({ to: "/w/$slug/team/$teamKey", params: { slug, teamKey } })
      }
      onJoinTeam={(teamId) =>
        void runAction(() => addTeamMember({ workspaceId, teamId, memberId: viewer.memberId }))
      }
      onRequestToJoin={(teamId) => void runAction(() => requestToJoin({ workspaceId, teamId }))}
      onCancelRequest={(teamId) => {
        const requestId = pending.get(teamId);
        if (requestId !== undefined)
          void runAction(() => cancelRequest({ workspaceId, requestId }));
      }}
      {...(viewer.isAdmin
        ? {
            onOpenMembersSettings: () =>
              void navigate({ to: "/w/$slug/settings/members", params: { slug } }),
          }
        : {})}
    />
  );
}
