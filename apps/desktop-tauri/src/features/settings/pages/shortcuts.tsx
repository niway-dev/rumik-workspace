import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import {
  osOfPlatform,
  resolveShortcut,
  shortcutKeys,
  SHORTCUT_KEYS,
} from "@rumik/domain/shortcuts";
import { Keycap, SettingsGroup, SettingsRow, type VisibleSettingsPage } from "@rumik/web-ui";
import { ShortcutsSettingsCard } from "../shortcuts-settings-card";
import { rowOf } from "./row";

const styles = stylex.create({ keys: { display: "flex", gap: "4px" } });

export function ShortcutsSettings({ page }: { page: VisibleSettingsPage }) {
  const t = useTranslations("settingsDesktop");
  const row = rowOf(page);
  const os = osOfPlatform(navigator.platform);
  return (
    <>
      <ShortcutsSettingsCard />
      <SettingsGroup title={t("groups.inApp")} scope="device">
        {SHORTCUT_KEYS.map((ref) => ({ ref, settingId: `shortcut-${resolveShortcut(ref).id}` }))
          .filter(({ settingId }) => page.settings.some((setting) => setting.id === settingId))
          .map(({ ref, settingId }) => (
            <SettingsRow key={ref} {...row(settingId)}>
              <span {...stylex.props(styles.keys)}>
                {shortcutKeys(ref, "desktop", os)?.map((key, index) => (
                  <Keycap key={`${key}${index}`}>{key}</Keycap>
                ))}
              </span>
            </SettingsRow>
          ))}
      </SettingsGroup>
    </>
  );
}
