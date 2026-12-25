import { createFileRoute } from "@tanstack/react-router";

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
  return <ConfirmingPreferences workspaceId={workspace.workspaceId} />;
}

/**
 * The account card lives on Connected accounts, but flows started before it moved, and older
 * desktop builds, still come back here: the confirmation runs on both routes.
 */
function ConfirmingPreferences({ workspaceId }: { workspaceId: string }) {
  useGitHubConfirmation(workspaceId, Route.useSearch());
  return <PreferencesScreen />;
}
