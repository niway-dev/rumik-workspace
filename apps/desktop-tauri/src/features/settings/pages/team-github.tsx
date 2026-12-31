import { useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { Button, SettingsNote, TeamGitHubSettings } from "@rumik/web-ui";
import { useLiveQueryState } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { SettingsFrame, useSettingsWrites, type TeamPageProps } from "./team-frame";

/**
 * A team's GitHub page. Repository links and rules are not in the replica, so it needs a
 * connection. Installing the GitHub App is the workspace's Integrations page.
 */
export function DesktopTeamGitHub({
  workspaceId,
  team,
  canManage,
  open,
  isAdmin,
}: TeamPageProps & {
  /** Only an admin can connect the GitHub App. */
  isAdmin: boolean;
  open(location: DesktopLocation): void;
}) {
  const client = useConvexClient();
  const { copy, online, error, run, clear } = useSettingsWrites();
  const [done, setDone] = useState<string | null>(null);
  const teamId = team.id;

  const setup = useLiveQueryState(api.github.getSetupStatus, online ? { workspaceId } : "skip");
  const connected = setup.value === undefined ? undefined : setup.value.installation !== null;
  const read = online && connected === true ? { workspaceId, teamId } : "skip";
  const links = useLiveQueryState(api.github.listRepoLinks, read);
  const rules = useLiveQueryState(api.github.listRules, read);
  const statuses = useLiveQueryState(api.statuses.listStatuses, read);
  const available = useLiveQueryState(
    api.github.listAvailableRepos,
    online && canManage && connected === true ? { workspaceId } : "skip",
  );

  if (!online) return <SettingsNote>{copy.offlineRead}</SettingsNote>;
  if (setup.failed || links.failed || rules.failed || statuses.failed || available.failed) {
    return <SettingsNote>{copy.loadFailed}</SettingsNote>;
  }

  /** A write whose success is not visible in the rows says so. */
  const announce = async (action: () => Promise<string>) => {
    setDone(null);
    clear();
    await run(async () => setDone(await action()));
  };

  return (
    <SettingsFrame error={error} onDismiss={clear}>
      {done === null ? null : (
        <div role="status">
          <SettingsNote>{done}</SettingsNote>
        </div>
      )}
      <TeamGitHubSettings
        teamName={team.name}
        canRead
        canManage={canManage}
        connected={connected}
        links={links.value}
        availableRepos={available.value}
        statuses={statuses.value}
        rules={rules.value}
        onLink={(repoExternalId) =>
          run(() => client.mutation(api.github.linkRepo, { workspaceId, teamId, repoExternalId }))
        }
        onUnlink={(repoLinkId) =>
          void run(() => client.mutation(api.github.unlinkRepo, { workspaceId, repoLinkId }))
        }
        onRefresh={() =>
          void announce(async () => {
            await client.mutation(api.github.refreshInstallationRepos, { workspaceId });
            return copy.refreshing;
          })
        }
        onCreateRule={({ repoLinkId, targetBranchGlob, allowBackward, ...draft }) =>
          run(() =>
            client.mutation(api.github.createRule, {
              workspaceId,
              teamId,
              ...draft,
              ...(allowBackward ? { allowBackward: true } : {}),
              ...(repoLinkId === null ? {} : { repoLinkId }),
              ...(targetBranchGlob === null ? {} : { targetBranchGlob }),
            }),
          )
        }
        onUpdateRule={(ruleId, patch) =>
          run(() => client.mutation(api.github.updateRule, { workspaceId, ruleId, patch }))
        }
        onToggleRule={(ruleId, enabled) =>
          void run(() =>
            client.mutation(api.github.updateRule, { workspaceId, ruleId, patch: { enabled } }),
          )
        }
        onArchiveRule={(ruleId) =>
          void run(() => client.mutation(api.github.archiveRule, { workspaceId, ruleId }))
        }
        onSeedRules={() =>
          void announce(async () => {
            const { created } = await client.mutation(api.github.seedDefaultRules, {
              workspaceId,
              teamId,
            });
            return created === 0 ? copy.hasRules : copy.defaultsAdded;
          })
        }
        copy={copy.github}
      />
      {connected === false && isAdmin ? (
        // The page is a column: the wrapper keeps the button at its own width.
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => open({ kind: "settings", page: "integrations" })}
          >
            {copy.openIntegrations}
          </Button>
        </div>
      ) : null}
    </SettingsFrame>
  );
}
