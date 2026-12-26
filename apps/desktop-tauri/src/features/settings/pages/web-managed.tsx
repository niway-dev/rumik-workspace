import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { SettingsGroup, SettingsRow, type VisibleSettingsPage } from "@rumik/web-ui";
import { WebActions } from "./web-actions";

const styles = stylex.create({
  note: { color: v5.ink3, fontSize: typeScale.label, lineHeight: 1.5, margin: "-16px 0 0" },
});

/**
 * A page the desktop does not manage: one row per setting and the way to the web page that changes
 * it. A server with no web app says so.
 */
export function WebManagedSettings({
  page,
  title,
  url,
}: {
  page: VisibleSettingsPage;
  title: string;
  /** `undefined`: the server has no web app. */
  url: string | undefined;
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
            <WebActions url={url} name={setting.label} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <p {...stylex.props(styles.note)}>{url === undefined ? t("noWeb") : t("webManaged")}</p>
    </>
  );
}
