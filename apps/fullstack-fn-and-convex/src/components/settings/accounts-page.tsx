import { useMutation } from "convex/react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useMyUsername } from "@rumik/sync-react";
import { SettingsGroup, TwoStepSettings, UsernameSetting } from "@rumik/web-ui";

import { GitHubAccountCard } from "@/components/github/github-account-card";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { saveField } from "@/lib/attempt";
import { authClient } from "@/lib/auth/auth-client";
import { settingText } from "@/lib/settings/settings-text";

/** The member's username, the services linked to them and how they sign in. */
export function AccountsPage({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const session = authClient.useSession();
  const mine = useMyUsername();
  const setMyUsername = useMutation(api.members.setMyUsername);
  return (
    <WebSettingsPage page="accounts">
      <SettingsGroup title="Accounts" scope="account">
        <UsernameSetting
          {...mine}
          onSave={(username) =>
            saveField("username", () => setMyUsername({ workspaceId, username }))
          }
        />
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
