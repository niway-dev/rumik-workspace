import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { useGitHubAccount } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  SettingsGroup,
  SettingsRow,
  TwoStepSettings,
  type VisibleSettingsPage,
} from "@rumik/web-ui";
import { useTwoStepAccount } from "@/features/account/account-actions";
import { rowOf } from "./row";
import { DesktopUsername } from "./username";
import { WebActions } from "./web-actions";

const styles = stylex.create({
  status: { color: v5.ink2, display: "block", marginBlockEnd: "2px" },
  testId: { display: "contents" },
});

/**
 * The member's username, linked GitHub account and two-step sign-in. The desktop only shows the synced GitHub
 * login: connecting it is done on the web, in Preferences.
 */
export function AccountsSettings({
  page,
  workspaceId,
  url,
}: {
  page: VisibleSettingsPage;
  workspaceId: string | null;
  url?: string;
}) {
  const t = useTranslations();
  const github = useGitHubAccount();
  const { settingId, label } = rowOf(page)("github-account");
  const twoStep = useTwoStepAccount();
  const twoStepRow = rowOf(page)("two-step-sign-in");
  return (
    <SettingsGroup title={t("settingsDesktop.groups.accounts")} scope="account">
      {workspaceId === null ? null : <DesktopUsername workspaceId={workspaceId} />}
      <div data-testid="github-account" {...stylex.props(styles.testId)}>
        <SettingsRow
          settingId={settingId}
          label={label}
          hint={
            <>
              <span {...stylex.props(styles.status)}>
                {!github.ready
                  ? t("github.account.loading")
                  : github.login === null
                    ? t("github.account.notConnected")
                    : t("github.account.connected", { login: github.login })}
              </span>
              {url === undefined ? t("settingsDesktop.noWeb") : t("github.account.hint")}
            </>
          }
        >
          <WebActions url={url} name={label} copy />
        </SettingsRow>
      </div>
      {twoStep === null ? null : (
        <TwoStepSettings
          client={twoStep.client}
          enabled={twoStep.enabled}
          settingId={twoStepRow.settingId}
          label={twoStepRow.label}
        />
      )}
    </SettingsGroup>
  );
}
