import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { HomeScreen } from "@/components/home/home-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { parseHomeSearch, type HomeSearch } from "@/lib/home-search";

export type { HomeSearch };

export const Route = createFileRoute("/_authenticated/w/$slug/")({
  validateSearch: parseHomeSearch,
  component: WorkspaceHome,
});

function WorkspaceHome() {
  const { slug } = Route.useParams();
  const { filter, peek } = Route.useSearch();
  const navigate = useNavigate();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <HomeScreen
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role === "owner" || workspace.role === "admin"}
      filter={filter}
      peek={peek}
      onPeekChange={(next) =>
        void navigate({
          to: "/w/$slug",
          params: { slug },
          search: (prev) => ({ ...prev, peek: next }),
          replace: true,
        })
      }
    />
  );
}
