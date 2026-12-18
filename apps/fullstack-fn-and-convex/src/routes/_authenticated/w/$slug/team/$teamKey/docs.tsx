import { Link, createFileRoute } from "@tanstack/react-router";

import { DocsScreen } from "@/components/docs/docs-screen";
import { Notice } from "@/components/page";
import { parseDocsSearch } from "@/lib/docs/docs-nav";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/docs")({
  validateSearch: parseDocsSearch,
  component: TeamDocsPage,
});

function TeamDocsPage() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <TeamDocsLoader slug={slug} teamKey={teamKey} workspaceId={workspace.workspaceId} />;
}

function TeamDocsLoader(props: { slug: string; teamKey: string; workspaceId: string }) {
  const { slug, teamKey, workspaceId } = props;
  const search = Route.useSearch();
  const team = useTeamByKey(workspaceId, teamKey, { fromReplica: true });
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
  return (
    <DocsScreen
      key={team.teamId}
      slug={slug}
      workspaceId={workspaceId}
      teamKey={teamKey}
      teamId={team.teamId}
      search={search}
    />
  );
}
