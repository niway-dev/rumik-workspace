import { useTranslations } from "@rumik/i18n";
import {
  deviceTimeZone,
  useAutoStartOnBranchCopy,
  useGitHubAccount,
  useMemberPrefs,
} from "@rumik/sync-react";
import { PreferencesForm } from "@rumik/web-ui";
import { CopyLink } from "@/features/account/copy-link";
import { Card } from "@/ui/card";

/**
 * The member's workspace preferences (time zone, week start, branch copy), kept apart from
 * `SettingsPage` because that page also renders signed out, with no replica behind it.
 */
export function MemberPreferencesCard({ githubUrl }: { githubUrl?: string }) {
  const t = useTranslations();
  const github = useGitHubAccount();
  const prefs = useMemberPrefs();
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  return (
    <Card title={t("memberPreferences.title")} description={t("memberPreferences.description")}>
      <PreferencesForm
        ready={prefs.ready}
        timezone={prefs.timezone}
        weekStartsOn={prefs.weekStartsOn}
        workspaceTimezone={prefs.workspaceTimezone}
        effectiveZone={prefs.effectiveZone}
        deviceZone={deviceTimeZone() ?? "UTC"}
        zoneNotice={prefs.zoneNotice}
        autoStart={autoStart}
        onTimezoneChange={prefs.setTimezone}
        onWeekStartChange={(day) => prefs.setWeekStartsOn(day as 1 | 2 | 3 | 4 | 5 | 6 | 7 | null)}
        onAutoStartChange={setAutoStart}
      />
      <div data-testid="github-account" style={{ marginTop: 16 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{t("github.account.label")}</div>
        <p style={{ margin: "4px 0", fontSize: 12.5, opacity: 0.8 }}>
          {!github.ready
            ? t("github.account.loading")
            : github.login === null
              ? t("github.account.notConnected")
              : t("github.account.connected", { login: github.login })}
        </p>
        <p style={{ margin: "4px 0 8px", fontSize: 12.5, opacity: 0.8 }}>
          {t("github.account.hint")}
        </p>
        {githubUrl === undefined ? null : (
          <CopyLink url={githubUrl} label={t("github.account.copyLabel")} />
        )}
      </div>
    </Card>
  );
}
