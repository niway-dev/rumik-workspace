import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { SUPPORTED_LOCALES, isLocale, useTranslations } from "@rumik/i18n";
import { deviceTimeZone, useMemberPrefs } from "@rumik/sync-react";
import { READING_FONTS, READING_SIZES, isReadingFont, isReadingSize } from "@rumik/tokens/reading";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  ChoiceMenu,
  SegmentedControl,
  SettingsGroup,
  SettingsRow,
  setReadingFont,
  setReadingSize,
  useReadingPreferences,
  type VisibleSettingsPage,
} from "@rumik/web-ui";
import { THEME_PREFERENCES, isThemePreference } from "@/api/types";
import { useSettings } from "@/app/settings-context";
import { ZonePicker } from "../zone-picker";
import { AppUpdateRow } from "@/features/updates/app-update-row";
import { rowOf } from "./row";

/** Message keys, mapped explicitly so a new value fails to compile until translated. */
const LOCALE_LABEL = { en: "language.en", es: "language.es" } as const;
const THEME_LABEL = {
  system: "settings.themeSystem",
  light: "settings.themeLight",
  dark: "settings.themeDark",
} as const;

const styles = stylex.create({
  block: { display: "block", marginBlockStart: "4px" },
  actions: { display: "flex", flexWrap: "wrap", gap: "6px", marginBlockStart: "6px" },
  error: { color: v5.danger },
});

export function PreferencesSettings({ page }: { page: VisibleSettingsPage }) {
  const t = useTranslations();
  const row = rowOf(page);
  const { settings, setLocale, setTheme } = useSettings();
  const reading = useReadingPreferences();
  const signedIn = page.settings.some((setting) => setting.id === "time-zone");
  return (
    <>
      <SettingsGroup title={t("settingsDesktop.groups.appearance")} scope="device">
        <SettingsRow {...row("theme")}>
          <SegmentedControl
            label={row("theme").label}
            value={settings.theme}
            options={THEME_PREFERENCES.map((theme) => ({
              value: theme,
              label: t(THEME_LABEL[theme]),
            }))}
            onChange={(next) => {
              if (isThemePreference(next)) void setTheme(next);
            }}
          />
        </SettingsRow>
        <SettingsRow {...row("language")}>
          <ChoiceMenu
            field
            label={row("language").label}
            value={settings.locale}
            options={SUPPORTED_LOCALES.map((locale) => ({
              value: locale,
              label: t(LOCALE_LABEL[locale]),
            }))}
            onChange={(next) => {
              if (isLocale(next)) void setLocale(next);
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settingsDesktop.groups.reading")} scope="device">
        <SettingsRow {...row("text-size")}>
          <ChoiceMenu
            field
            label={row("text-size").label}
            value={reading.size}
            options={READING_SIZES.map((size) => ({
              value: size,
              label: t(`settingsDesktop.size.${size}`),
            }))}
            onChange={(next) => {
              if (isReadingSize(next)) setReadingSize(next);
            }}
          />
        </SettingsRow>
        <SettingsRow {...row("reading-font")}>
          <ChoiceMenu
            field
            label={row("reading-font").label}
            value={reading.font}
            options={READING_FONTS.map((font) => ({
              value: font,
              label: t(`settingsDesktop.font.${font}`),
            }))}
            onChange={(next) => {
              if (isReadingFont(next)) setReadingFont(next);
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      {/* Dates are synced with the account, so signed out there is nothing to read them from. */}
      {signedIn ? <DatesGroup page={page} /> : null}
      <SettingsGroup title={t("settingsDesktop.groups.updates")} scope="device">
        <AppUpdateRow row={row("app-updates")} />
      </SettingsGroup>
    </>
  );
}

function DatesGroup({ page }: { page: VisibleSettingsPage }) {
  const t = useTranslations("settingsDesktop");
  const row = rowOf(page);
  const prefs = useMemberPrefs();
  const [failure, setFailure] = useState<string | null>(null);
  const deviceZone = deviceTimeZone() ?? "UTC";

  const attempt = async (write: () => Promise<void>, message: string) => {
    setFailure(null);
    try {
      await write();
    } catch {
      setFailure(message);
    }
  };
  const setZone = (zone: string | null) =>
    void attempt(() => prefs.setTimezone(zone), t("zoneSaveFailed"));

  const zone = row("time-zone");
  const useDevice = prefs.effectiveZone !== deviceZone;
  const useWorkspace = prefs.timezone !== undefined;
  return (
    <SettingsGroup title={t("groups.dates")} scope="account">
      {!prefs.ready ? (
        <SettingsRow {...zone}>
          <span role="status">{t("syncing")}</span>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow
            settingId={zone.settingId}
            label={zone.label}
            hint={
              <>
                {zone.hint}
                {prefs.zoneNotice === null ? null : (
                  <span role="note" {...stylex.props(styles.block)}>
                    {t("zoneInvalid", {
                      zone: prefs.timezone ?? "",
                      effective: prefs.effectiveZone,
                    })}
                  </span>
                )}
                {useDevice || useWorkspace ? (
                  <span {...stylex.props(styles.actions)}>
                    {useDevice ? (
                      <Button variant="outline" size="xs" onClick={() => setZone(deviceZone)}>
                        {t("useDeviceZone")}
                      </Button>
                    ) : null}
                    {useWorkspace ? (
                      <Button variant="outline" size="xs" onClick={() => setZone(null)}>
                        {t("useWorkspaceZone")}
                      </Button>
                    ) : null}
                  </span>
                ) : null}
                {failure === null ? null : (
                  <span role="alert" {...stylex.props(styles.block, styles.error)}>
                    {failure}
                  </span>
                )}
              </>
            }
          >
            <ZonePicker
              value={prefs.timezone}
              workspaceZone={prefs.workspaceTimezone ?? "UTC"}
              deviceZone={deviceZone}
              onChange={setZone}
            />
          </SettingsRow>
          <SettingsRow {...row("week-start")}>
            <ChoiceMenu
              field
              label={row("week-start").label}
              value={prefs.weekStartsOn === undefined ? "" : String(prefs.weekStartsOn)}
              options={(["", "1", "2", "3", "4", "5", "6", "7"] as const).map((day) => ({
                value: day,
                label: t(`weekdays.${day === "" ? "default" : day}`),
              }))}
              onChange={(next) =>
                void attempt(
                  () =>
                    prefs.setWeekStartsOn(
                      next === "" ? null : (Number(next) as 1 | 2 | 3 | 4 | 5 | 6 | 7),
                    ),
                  t("weekSaveFailed"),
                )
              }
            />
          </SettingsRow>
        </>
      )}
    </SettingsGroup>
  );
}
