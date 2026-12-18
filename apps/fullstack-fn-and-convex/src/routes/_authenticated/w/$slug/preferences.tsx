import { createFileRoute } from "@tanstack/react-router";

import { GitHubAccountCard } from "@/components/github/github-account-card";
import { validateGitHubSearch } from "@/components/github/github-search";
import { useGitHubConfirmation } from "@/components/github/use-github-confirmation";
import { PreferencesScreen } from "@/components/preferences/preferences-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/preferences")({
  validateSearch: validateGitHubSearch,
  component: PreferencesPage,
});

function PreferencesPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return <PreferencesScreen />;
  return <WithGitHub slug={slug} workspaceId={workspace.workspaceId} />;
}

function WithGitHub({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  useGitHubConfirmation(workspaceId, Route.useSearch());
  return (
    <PreferencesScreen>
      <GitHubAccountCard workspaceId={workspaceId} slug={slug} />
    </PreferencesScreen>
  );
}
