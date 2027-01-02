import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";

import { TeamIssues, type Layout } from "@/components/issues/team-issues";
import { Notice } from "@/components/page";
import { docHref } from "@/lib/docs/docs-nav";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/issues")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { layout: Layout; peek: string | undefined; view?: string | undefined } => ({
    layout: search.layout === "list" || search.layout === "calendar" ? search.layout : "board",
    peek: typeof search.peek === "string" ? search.peek : undefined,
    view: typeof search.view === "string" && search.view !== "" ? search.view : undefined,
  }),
  component: TeamIssuesPage,
});

function TeamIssuesPage() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamLoader
      slug={slug}
      teamKey={teamKey}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role === "owner" || workspace.role === "admin"}
    />
  );
}

function TeamLoader(props: {
  slug: string;
  teamKey: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const { slug, teamKey, workspaceId, isAdmin } = props;
  const team = useTeamByKey(workspaceId, props.teamKey, { fromReplica: true });
  const { layout, peek, view } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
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
    <TeamIssues
      key={team.teamId}
      workspaceId={workspaceId}
      team={team}
      isAdmin={isAdmin}
      layout={layout}
      peek={peek}
      view={view}
      onSearchChange={(next) =>
        void navigate({ search: (prev) => ({ ...prev, ...next }), replace: true })
      }
      onOpenIssue={(otherTeamKey, token) =>
        void navigate({
          to: "/w/$slug/team/$teamKey/issues",
          params: { slug, teamKey: otherTeamKey },
          search: (prev) => ({ layout: prev.layout, peek: token }),
        })
      }
      onOpenSprint={() =>
        void navigate({ to: "/w/$slug/team/$teamKey/sprints", params: { slug, teamKey } })
      }
      onOpenTrash={() => void navigate({ to: "/w/$slug/trash", params: { slug } })}
      onLeave={() => void navigate({ to: "/w/$slug", params: { slug } })}
      slug={slug}
      onOpenDoc={(target, options) => {
        if (options.newTab) {
          window.open(docHref(slug, target.docId, target.teamKey), "_blank", "noopener,noreferrer");
          return;
        }
        if (target.teamKey !== undefined) {
          void navigate({
            to: "/w/$slug/team/$teamKey/docs",
            params: { slug, teamKey: target.teamKey },
            search: { doc: target.docId, tab: "editor" },
          });
        } else {
          void navigate({
            to: "/w/$slug/docs",
            params: { slug },
            search: { doc: target.docId, tab: "editor" },
          });
        }
      }}
    />
  );
}
