import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, SettingsGroup, SettingsRow } from "@rumik/web-ui";
import { commands, type AdeConfig } from "@/bindings";
import { ADE_CONFIG_CHANGED } from "@/features/docs/use-ade-resolver";
import { DirtyField } from "./dirty-field";

const styles = stylex.create({
  status: { display: "block", marginBlockStart: "4px" },
  alert: { color: v5.danger, display: "block", fontSize: typeScale.label, marginBlockStart: "4px" },
});

type AdeApi = {
  get(): Promise<AdeConfig>;
  set(preset: "claude" | null, binaryPath: string | null): Promise<AdeConfig>;
};

const tauriAdeApi: AdeApi = {
  get: () => commands.adeGetConfig(),
  set: (preset, binaryPath) => commands.adeSetConfig(preset, binaryPath),
};

/**
 * The AI CLI that proposes a merge for an offline conflict. Only `claude` has a preset: the
 * others cannot turn their tools off (`docs/features/docs-bank.md`, Decisions). The binary is an
 * absolute path the member chose; the Rust core validates it again at every run.
 */
export function AdeSettingsCard({ api = tauriAdeApi }: { api?: AdeApi }) {
  const t = useTranslations();
  const [config, setConfig] = useState<AdeConfig | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get()
      .then((next) => {
        if (live) setConfig(next);
      })
      // No native core (a browser preview, a test): the preset shows as off.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);

  const save = async (preset: "claude" | null, binaryPath: string | null): Promise<boolean> => {
    setFailure(null);
    try {
      const next = await api.set(preset, binaryPath);
      setConfig(next);
      window.dispatchEvent(new Event(ADE_CONFIG_CHANGED));
      return true;
    } catch (error) {
      setFailure(typeof error === "string" ? error : t("ade.saveFailed"));
      return false;
    }
  };

  const on = config?.preset === "claude";
  return (
    <SettingsGroup title={t("settingsDesktop.groups.offlineMerges")} scope="device">
      <SettingsRow
        settingId="claude-binary"
        htmlFor="ade-binary"
        label={t("ade.binaryLabel")}
        hint={
          <>
            {t("settingsRegistry.settings.claude-binary.hint")}
            <span {...stylex.props(styles.status)}>
              {on ? t("ade.enabled") : t("ade.disabled")}
            </span>
            {failure === null ? null : (
              <span role="alert" {...stylex.props(styles.alert)}>
                {failure}
              </span>
            )}
          </>
        }
      >
        <DirtyField
          id="ade-binary"
          stored={config?.binaryPath ?? ""}
          placeholder="/usr/local/bin/claude"
          saveLabel={t("ade.save")}
          onSave={(path) => save("claude", path)}
        />
        {on ? (
          <Button variant="ghost" size="sm" onClick={() => void save(null, null)}>
            {t("ade.clear")}
          </Button>
        ) : null}
      </SettingsRow>
    </SettingsGroup>
  );
}
