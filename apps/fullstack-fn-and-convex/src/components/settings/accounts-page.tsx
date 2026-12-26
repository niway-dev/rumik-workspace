import { SettingsGroup } from "@rumik/web-ui";

import { GitHubAccountCard } from "@/components/github/github-account-card";
import { WebSettingsPage } from "@/components/settings/web-settings-page";

/** Services linked to the member, not to the workspace. */
export function AccountsPage({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  return (
    <WebSettingsPage page="accounts">
      <SettingsGroup title="Accounts" scope="account">
        <GitHubAccountCard slug={slug} workspaceId={workspaceId} />
      </SettingsGroup>
    </WebSettingsPage>
  );
}
