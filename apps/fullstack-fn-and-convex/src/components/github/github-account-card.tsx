import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useGitHubAccount } from "@rumik/sync-react";
import { Button, SettingsRow } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { errorMessage } from "@/lib/convex-errors";
import { settingText } from "@/lib/settings/settings-text";
import { goToGitHub } from "./navigation";
import { returnPathOf } from "./github-search";

/**
 * Connected accounts → GitHub. The login is read from the synced replica, so it shows offline and
 * on every device the moment a connect or disconnect lands. Connecting proves the account through
 * GitHub's own authorization page; the member id is never typed in.
 */
export function GitHubAccountCard({ workspaceId, slug }: { workspaceId: string; slug: string }) {
  const account = useGitHubAccount();
  const setup = useQuery(convexQuery(api.github.getSetupStatus, { workspaceId }));
  const start = useMutation(api.github.startUserOAuth);
  const disconnect = useMutation(api.github.disconnectExternalIdentity);
  const text = settingText("github-account");

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const row = (hint: string, control?: ReactNode) => (
    <SettingsRow settingId="github-account" label={text.label} hint={hint}>
      {control}
    </SettingsRow>
  );

  // Nothing to connect to until an operator has set the GitHub App up on this deployment. A
  // member who already has a login keeps the button, to disconnect it.
  if (setup.data === undefined || !account.ready) return row("Loading…");
  if (account.login !== null) {
    return row(
      `Connected as @${account.login}. Pull requests you open are credited to you.`,
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void run(async () => {
            await disconnect({ workspaceId });
            toast.success("GitHub account disconnected");
          })
        }
      >
        Disconnect
      </Button>,
    );
  }
  if (!setup.data.configured) return row("GitHub is not set up on this server yet.");
  return row(
    `Not connected. ${text.hint}`,
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        void run(async () => {
          const { authorizeUrl } = await start({
            workspaceId,
            returnPath: returnPathOf(slug, "settings/accounts"),
          });
          goToGitHub(authorizeUrl);
        })
      }
    >
      Connect GitHub
    </Button>,
  );
}
