import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { PageHeader, TeamMark } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Grow, List, Mono, Muted, PageBody, Row, Section } from "@/components/page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/")({
  component: WorkspaceHome,
});

function WorkspaceHome() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  const workspaceId = workspace.status === "ready" ? workspace.workspaceId : null;
  const details = useQuery(
    convexQuery(api.workspaces.getWorkspace, workspaceId ? { workspaceId } : "skip"),
  );
  const teams = useQuery(convexQuery(api.teams.listTeams, workspaceId ? { workspaceId } : "skip"));
  const mine = (teams.data ?? []).filter((team) => team.isMember);

  return (
    <>
      <PageHeader title={details.data?.name ?? slug} />
      <PageBody>
        <Section title="Your teams">
          {teams.data !== undefined && mine.length === 0 ? (
            <Muted>
              You are not in a team yet.{" "}
              <Link to="/w/$slug/teams" params={{ slug }}>
                Browse all teams
              </Link>
            </Muted>
          ) : (
            <List>
              {mine.map((team) => (
                <Row key={team.teamId}>
                  <TeamMark teamKey={team.key} open />
                  <Grow>
                    <Link to="/w/$slug/team/$teamKey/settings" params={{ slug, teamKey: team.key }}>
                      {team.name}
                    </Link>
                  </Grow>
                  <Mono>{team.key}</Mono>
                </Row>
              ))}
            </List>
          )}
        </Section>
      </PageBody>
    </>
  );
}
