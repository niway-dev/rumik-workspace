import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Badge, Button, PageHeader, TeamMark } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Actions, Grow, List, Mono, PageBody, Row } from "@/components/page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorMessage } from "@/lib/convex-errors";

export const Route = createFileRoute("/_authenticated/w/$slug/teams")({
  component: TeamsPage,
});

function TeamsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamsList
      slug={slug}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role !== "member"}
    />
  );
}

function TeamsList({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const requests = useQuery(convexQuery(api.joinRequests.listMyJoinRequests, { workspaceId }));
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const requestToJoin = useMutation(api.joinRequests.requestToJoinTeam);
  const cancelRequest = useMutation(api.joinRequests.cancelJoinRequest);
  const addTeamMember = useMutation(api.teams.addTeamMember);

  const pendingByTeam = new Map(
    (requests.data ?? [])
      .filter((request) => request.status === "pending")
      .map((request) => [request.teamId, request.requestId]),
  );

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <>
      <PageHeader title="All teams" />
      <PageBody>
        <List>
          {(teams.data ?? []).map((team) => {
            const requestId = pendingByTeam.get(team.teamId);
            return (
              <Row key={team.teamId}>
                <TeamMark teamKey={team.key} open={team.isMember} />
                <Grow>{team.name}</Grow>
                <Mono>{team.key}</Mono>
                <Actions>
                  {team.isMember ? (
                    <Button
                      variant="outline"
                      size="sm"
                      render={
                        <Link
                          to="/w/$slug/team/$teamKey/settings"
                          params={{ slug, teamKey: team.key }}
                        />
                      }
                    >
                      Open
                    </Button>
                  ) : requestId !== undefined ? (
                    <>
                      <Badge variant="secondary">Requested</Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => run(() => cancelRequest({ workspaceId, requestId }))}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : isAdmin ? (
                    <Button
                      size="sm"
                      disabled={details.data === undefined}
                      onClick={() =>
                        run(() =>
                          addTeamMember({
                            workspaceId,
                            teamId: team.teamId,
                            memberId: details.data!.me.memberId,
                          }),
                        )
                      }
                    >
                      Join
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => run(() => requestToJoin({ workspaceId, teamId: team.teamId }))}
                    >
                      Request to join
                    </Button>
                  )}
                </Actions>
              </Row>
            );
          })}
        </List>
      </PageBody>
    </>
  );
}
