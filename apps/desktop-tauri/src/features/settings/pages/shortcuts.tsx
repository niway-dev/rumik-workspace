import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { osOfPlatform, shortcutKeys, SHORTCUT_LIST } from "@rumik/domain/shortcuts";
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
        {SHORTCUT_LIST.filter((spec) =>
          page.settings.some((setting) => setting.id === `shortcut-${spec.id}`),
        ).map((spec) => (
          <SettingsRow key={spec.id} {...row(`shortcut-${spec.id}`)}>
            <span {...stylex.props(styles.keys)}>
              {shortcutKeys(spec.id as never, "desktop", os)?.map((key, index) => (
                <Keycap key={`${key}${index}`}>{key}</Keycap>
              ))}
            </span>
          </SettingsRow>
        ))}
      </SettingsGroup>
    </>
  );
}
