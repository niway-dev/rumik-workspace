import { useTranslations } from "@rumik/i18n";
import { deviceTimeZone, useAutoStartOnBranchCopy, useMemberPrefs } from "@rumik/sync-react";
import { PreferencesForm } from "@rumik/web-ui";
import { Card } from "@/ui/card";

/**
 * The member's workspace preferences (time zone, week start, branch copy), kept apart from
 * `SettingsPage` because that page also renders signed out, with no replica behind it.
 */
export function MemberPreferencesCard() {
  const t = useTranslations();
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
    </Card>
  );
}
