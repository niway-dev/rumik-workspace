import { createFileRoute } from "@tanstack/react-router";

import { validateGitHubSearch } from "@/components/github/github-search";
import { useGitHubConfirmation } from "@/components/github/use-github-confirmation";
import { AccountsPage } from "@/components/settings/accounts-page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/accounts")({
  validateSearch: validateGitHubSearch,
  component: AccountsRoute,
});

function AccountsRoute() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <ConfirmingAccounts
      key={workspace.workspaceId}
      slug={slug}
      workspaceId={workspace.workspaceId}
    />
  );
}

function ConfirmingAccounts(props: { slug: string; workspaceId: string }) {
  useGitHubConfirmation(props.workspaceId, Route.useSearch());
  return <AccountsPage {...props} />;
}
