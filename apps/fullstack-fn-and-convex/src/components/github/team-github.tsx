import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { TeamGitHubSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";
import { attempt } from "@/lib/attempt";

/**
 * A team's GitHub page: the rules that decide how pull requests move its issues, and the
 * repositories they are limited to (none linked means every connected one). Anyone who can read
 * the team sees them; an admin or a team lead edits. A rule moves an issue forward unless it is
 * allowed to move the issue back, so a team opts in to dragging work backwards.
 */
export function TeamGitHub({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  const { teamId } = team;
  const setup = useQuery(
    convexQuery(api.github.getSetupStatus, canRead ? { workspaceId } : "skip"),
  );
  const connected = setup.data === undefined ? undefined : setup.data.installation !== null;
  const read = canRead && connected === true ? { workspaceId, teamId } : "skip";
  const links = useQuery(convexQuery(api.github.listRepoLinks, read));
  const rules = useQuery(convexQuery(api.github.listRules, read));
  const statuses = useQuery(convexQuery(api.statuses.listStatuses, read));
  const available = useQuery(
    convexQuery(
      api.github.listAvailableRepos,
      canManage && connected === true ? { workspaceId } : "skip",
    ),
  );
  const link = useMutation(api.github.linkRepo);
  const unlink = useMutation(api.github.unlinkRepo);
  const refresh = useMutation(api.github.refreshInstallationRepos);
  const create = useMutation(api.github.createRule);
  const update = useMutation(api.github.updateRule);
  const archive = useMutation(api.github.archiveRule);
  const seed = useMutation(api.github.seedDefaultRules);

  return (
    <TeamGitHubSettings
      teamName={team.name}
      canRead={canRead}
      canManage={canManage}
      connected={connected}
      links={links.data}
      availableRepos={available.data}
      statuses={statuses.data}
      rules={rules.data}
      onLink={(repoExternalId) => attempt(() => link({ workspaceId, teamId, repoExternalId }))}
      onUnlink={(repoLinkId) => void attempt(() => unlink({ workspaceId, repoLinkId }))}
      onRefresh={() =>
        void attempt(async () => {
          await refresh({ workspaceId });
          toast.success("Refreshing the repository list from GitHub");
        })
      }
      onCreateRule={({ repoLinkId, targetBranchGlob, allowBackward, ...draft }) =>
        attempt(() =>
          create({
            workspaceId,
            teamId,
            ...draft,
            ...(allowBackward ? { allowBackward: true } : {}),
            ...(repoLinkId === null ? {} : { repoLinkId }),
            ...(targetBranchGlob === null ? {} : { targetBranchGlob }),
          }),
        )
      }
      onUpdateRule={(ruleId, patch) => attempt(() => update({ workspaceId, ruleId, patch }))}
      onToggleRule={(ruleId, enabled) =>
        void attempt(() => update({ workspaceId, ruleId, patch: { enabled } }))
      }
      onArchiveRule={(ruleId) => void attempt(() => archive({ workspaceId, ruleId }))}
      onSeedRules={() =>
        void attempt(async () => {
          const { created } = await seed({ workspaceId, teamId });
          toast.success(created === 0 ? "The team already has rules" : "Default rules added");
        })
      }
    />
  );
}
