import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { useGitHubAccount } from "@rumik/sync-react";
import { Button } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Actions, Grow, Muted, Row, Section } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";
import { goToGitHub } from "./navigation";
import { returnPathOf } from "./github-search";

/**
 * Preferences → GitHub account. The login is read from the synced replica, so it shows offline and
 * on every device the moment a connect or disconnect lands. Connecting proves the account through
 * GitHub's own authorization page; the member id is never typed in.
 */
export function GitHubAccountCard({ workspaceId, slug }: { workspaceId: string; slug: string }) {
  const account = useGitHubAccount();
  const setup = useQuery(convexQuery(api.github.getSetupStatus, { workspaceId }));
  const start = useMutation(api.github.startUserOAuth);
  const disconnect = useMutation(api.github.disconnectExternalIdentity);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // Nothing to connect to until an operator has set the GitHub App up on this deployment. A
  // member who already has a login keeps the card, to disconnect it.
  if (setup.data === undefined) return null;
  if (!setup.data.configured && account.login === null) return null;

  return (
    <Section title="GitHub account">
      {!account.ready ? (
        <Muted>Loading…</Muted>
      ) : account.login === null ? (
        <Row>
          <Grow>
            <Muted>
              Connect your GitHub account so pull requests you open are matched to you, and a pull
              request from a fork counts as yours when you are on the issue&apos;s team.
            </Muted>
          </Grow>
          <Actions>
            <Button
              size="sm"
              onClick={() =>
                void run(async () => {
                  const { authorizeUrl } = await start({
                    workspaceId,
                    returnPath: returnPathOf(slug, "preferences"),
                  });
                  goToGitHub(authorizeUrl);
                })
              }
            >
              Connect GitHub account
            </Button>
          </Actions>
        </Row>
      ) : (
        <Row>
          <Grow>@{account.login}</Grow>
          <Actions>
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
            </Button>
          </Actions>
        </Row>
      )}
    </Section>
  );
}
