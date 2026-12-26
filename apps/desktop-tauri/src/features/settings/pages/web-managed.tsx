import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useTranslations } from "@rumik/i18n";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { SettingsGroup, SettingsRow, type VisibleSettingsPage } from "@rumik/web-ui";
import { WebActions } from "./web-actions";

const styles = stylex.create({
  value: { color: v5.ink2, overflowWrap: "anywhere" },
  note: { color: v5.ink3, fontSize: typeScale.label, lineHeight: 1.5, margin: "-16px 0 0" },
});

/**
 * A page the desktop does not manage yet: one row per setting, with what the replica already knows
 * about it and the way to the web page that changes it. A server with no web app says so.
 */
export function WebManagedSettings({
  page,
  title,
  url,
  copy = false,
  values = {},
  actions = {},
  extra,
}: {
  page: VisibleSettingsPage;
  title: string;
  /** `undefined`: the server has no web app. */
  url: string | undefined;
  copy?: boolean;
  /** The read-only value of a row, by setting id. */
  values?: Partial<Record<string, ReactNode>>;
  /** A row the desktop can act on itself, by setting id. */
  actions?: Partial<Record<string, ReactNode>>;
  /** Rows for what the desktop shows itself and the registry does not list. */
  extra?: ReactNode;
}) {
  const t = useTranslations("settingsDesktop");
  return (
    <>
      <SettingsGroup title={title} scope={page.settings[0]?.scope}>
        {page.settings.map((setting) => (
          <SettingsRow
            key={setting.id}
            settingId={setting.id}
            label={setting.label}
            hint={setting.hint || undefined}
          >
            {values[setting.id] === undefined ? null : (
              <span {...stylex.props(styles.value)}>{values[setting.id]}</span>
            )}
            {actions[setting.id] ?? <WebActions url={url} name={setting.label} copy={copy} />}
          </SettingsRow>
        ))}
        {extra}
      </SettingsGroup>
      <p {...stylex.props(styles.note)}>{url === undefined ? t("noWeb") : t("webManaged")}</p>
    </>
  );
}
