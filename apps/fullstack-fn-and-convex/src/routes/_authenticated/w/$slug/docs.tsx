import { createFileRoute } from "@tanstack/react-router";

import { DocsScreen } from "@/components/docs/docs-screen";
import { parseDocsSearch } from "@/lib/docs/docs-nav";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/docs")({
  validateSearch: parseDocsSearch,
  component: WorkspaceDocsPage,
});

function WorkspaceDocsPage() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <DocsScreen slug={slug} workspaceId={workspace.workspaceId} search={search} />;
}
