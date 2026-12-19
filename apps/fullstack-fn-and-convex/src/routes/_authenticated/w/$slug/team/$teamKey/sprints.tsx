import { Link, createFileRoute } from "@tanstack/react-router";

import { Notice } from "@/components/page";
import { SprintsScreen } from "@/components/sprints/sprints-screen";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/sprints")({
  component: TeamSprintsPage,
});

function TeamSprintsPage() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamSprintsLoader
      slug={slug}
      teamKey={teamKey}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role !== "member"}
    />
  );
}

function TeamSprintsLoader(props: {
  slug: string;
  teamKey: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const { slug, teamKey, workspaceId, isAdmin } = props;
  // The server answer carries the member's role; the replica one does not, and only a lead or an
  // admin may write, so the screen waits for the server.
  const team = useTeamByKey(workspaceId, teamKey);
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
  // Sprints sync to the team's members: an admin outside the team has no replica of them.
  if (!team.isMember) {
    return (
      <Notice>
        <p>Join {team.name} to see its sprints.</p>
        <Link to="/w/$slug/team/$teamKey" params={{ slug, teamKey }}>
          Team overview
        </Link>
      </Notice>
    );
  }
  return (
    <SprintsScreen
      key={team.teamId}
      workspaceId={workspaceId}
      teamId={team.teamId}
      teamName={team.name}
      canManage={isAdmin || team.myRole === "lead"}
    />
  );
}
