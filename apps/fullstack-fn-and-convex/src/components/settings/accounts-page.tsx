import { SettingsGroup, TwoStepSettings } from "@rumik/web-ui";

import { GitHubAccountCard } from "@/components/github/github-account-card";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { authClient } from "@/lib/auth/auth-client";
import { settingText } from "@/lib/settings/settings-text";

/** Services linked to the member, not to the workspace, and how the member signs in. */
export function AccountsPage({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const session = authClient.useSession();
  return (
    <WebSettingsPage page="accounts">
      <SettingsGroup title="Accounts" scope="account">
        <GitHubAccountCard slug={slug} workspaceId={workspaceId} />
        <TwoStepSettings
          client={authClient}
          enabled={session.data ? session.data.user.twoFactorEnabled === true : null}
          settingId="two-step-sign-in"
          label={settingText("two-step-sign-in").label}
        />
      </SettingsGroup>
    </WebSettingsPage>
  );
}
