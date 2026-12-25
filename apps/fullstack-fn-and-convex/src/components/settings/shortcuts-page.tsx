import * as stylex from "@stylexjs/stylex";
import { SHORTCUT_LIST, bindingKeys, rowsFor } from "@rumik/domain/shortcuts";
import { Keycap, SettingsGroup, SettingsRow, currentOs } from "@rumik/web-ui";

import { WebSettingsPage } from "@/components/settings/web-settings-page";

const styles = stylex.create({
  keys: { display: "flex", gap: "4px" },
});

/** The keys the web app listens to, read from the shortcut table. The browser owns global ones. */
export function ShortcutsPage() {
  const os = currentOs();
  return (
    <WebSettingsPage page="shortcuts">
      <SettingsGroup title="Inside Rumik" scope="device">
        {SHORTCUT_LIST.flatMap((spec) => {
          if (spec.menu?.includes("web") !== true) return [];
          const row = rowsFor(spec, "web", os)[0];
          if (row === undefined) return [];
          return [
            <SettingsRow
              key={spec.id}
              settingId={`shortcut-${spec.id}`}
              label={spec.labels?.web ?? spec.label}
            >
              <span {...stylex.props(styles.keys)}>
                {bindingKeys(row.binding, os).map((key, index) => (
                  // A sequence repeats keys ("G" "G"), so the position is part of the identity.
                  <Keycap key={`${index}-${key}`}>{key}</Keycap>
                ))}
              </span>
            </SettingsRow>,
          ];
        })}
      </SettingsGroup>
    </WebSettingsPage>
  );
}
