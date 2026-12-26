import * as stylex from "@stylexjs/stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useTranslations } from "@rumik/i18n";
import { useAutoStartOnBranchCopy } from "@rumik/sync-react";
import {
  Button,
  IssuesWorkspaceSettings,
  SettingsGroup,
  SettingsRow,
  Switch,
  type VisibleSettings,
  type VisibleSettingsPage,
  type IssuesWorkspaceSettingsProps,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { rowOf } from "./row";
import { useSettingsWrites } from "./team-frame";
import { useTeamSettingsCopy } from "./team-settings-copy";

const styles = stylex.create({
  teams: { display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "flex-end" },
});

/** The Issues page with its workspace fields saved to the server. */
export function DesktopIssuesSettings({
  workspaceId,
  ...props
}: Omit<Parameters<typeof IssuesSettings>[0], "onSaveTemplate"> & { workspaceId: string }) {
  const client = useConvexClient();
  const { save } = useSettingsWrites();
  return (
    <IssuesSettings
      {...props}
      onSaveTemplate={(branchNameTemplate) =>
        save(() =>
          client.mutation(api.workspaces.updateWorkspace, { workspaceId, branchNameTemplate }),
        )
      }
    />
  );
}

export function IssuesSettings({
  page,
  teams,
  template,
  prefix,
  syncing,
  canEdit,
  onSaveTemplate,
  open,
}: {
  page: VisibleSettingsPage;
  teams: VisibleSettings["teams"];
  template: string | undefined;
  prefix: string | undefined;
  syncing: boolean;
  /** Only an admin changes the branch name template. */
  canEdit: boolean;
  onSaveTemplate: IssuesWorkspaceSettingsProps["onSaveTemplate"];
  open(location: DesktopLocation): void;
}) {
  const t = useTranslations("settingsDesktop");
  const copy = useTeamSettingsCopy();
  const row = rowOf(page);
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const start = row("start-on-branch-copy");
  const waiting = <span role="status">{t("syncing")}</span>;
  return (
    <>
      <SettingsGroup title={t("groups.forYou")} scope="account">
        <SettingsRow {...start}>
          <Switch
            aria-label={start.label}
            checked={autoStart}
            onCheckedChange={(checked) => setAutoStart(checked)}
          />
        </SettingsRow>
      </SettingsGroup>
      <IssuesWorkspaceSettings
        details={
          syncing || prefix === undefined
            ? undefined
            : { issuePrefix: prefix, branchNameTemplate: template ?? null }
        }
        // The values come from the replica: there is no failed read to retry.
        onRetry={() => {}}
        canEdit={canEdit}
        onSaveTemplate={onSaveTemplate}
        copy={{ ...copy.issues, group: t("groups.forWorkspace") }}
      />
      <SettingsGroup title={t("groups.setByTeam")} scope="workspace">
        <SettingsRow {...row("team-workflow-links")}>
          <span {...stylex.props(styles.teams)}>
            {syncing
              ? waiting
              : teams.map((team) => (
                  <Button
                    key={team.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      open({ kind: "settings", page: "team-statuses", teamId: team.id })
                    }
                  >
                    {team.name}
                  </Button>
                ))}
          </span>
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
