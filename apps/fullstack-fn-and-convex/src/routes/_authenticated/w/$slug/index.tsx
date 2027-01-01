import { createFileRoute } from "@tanstack/react-router";

import { HomeScreen } from "@/components/home/home-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/")({
  // `?filter=` opens the "Assigned to me" or "Created by me" tab; anything else opens Today.
  validateSearch: (search: Record<string, unknown>): { filter?: "assigned" | "created" } =>
    search.filter === "assigned" || search.filter === "created" ? { filter: search.filter } : {},
  component: WorkspaceHome,
});

function WorkspaceHome() {
  const { slug } = Route.useParams();
  const { filter } = Route.useSearch();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <HomeScreen
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role === "owner" || workspace.role === "admin"}
      filter={filter}
    />
  );
}
