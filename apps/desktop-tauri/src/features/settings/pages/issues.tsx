import * as stylex from "@stylexjs/stylex";
import { DEFAULT_BRANCH_TEMPLATE } from "@rumik/domain/git";
import { useTranslations } from "@rumik/i18n";
import { useAutoStartOnBranchCopy } from "@rumik/sync-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  SettingsGroup,
  SettingsRow,
  Switch,
  type VisibleSettings,
  type VisibleSettingsPage,
} from "@rumik/web-ui";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { rowOf } from "./row";

const styles = stylex.create({
  fixed: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.label },
  teams: { display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "flex-end" },
});

export function IssuesSettings({
  page,
  teams,
  template,
  prefix,
  syncing,
  open,
}: {
  page: VisibleSettingsPage;
  teams: VisibleSettings["teams"];
  template: string | undefined;
  prefix: string | undefined;
  syncing: boolean;
  open(location: DesktopLocation): void;
}) {
  const t = useTranslations("settingsDesktop");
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
      <SettingsGroup title={t("groups.forWorkspace")} scope="workspace">
        <SettingsRow {...row("branch-template")}>
          {syncing ? (
            waiting
          ) : (
            <code {...stylex.props(styles.fixed)}>{template ?? DEFAULT_BRANCH_TEMPLATE}</code>
          )}
        </SettingsRow>
        <SettingsRow {...row("issue-prefix")}>
          {syncing ? (
            waiting
          ) : prefix === undefined ? (
            t("notSet")
          ) : (
            <code {...stylex.props(styles.fixed)}>{prefix}</code>
          )}
        </SettingsRow>
      </SettingsGroup>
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
