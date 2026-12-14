import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { commands, type AdeConfig } from "@/bindings";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import { ADE_CONFIG_CHANGED } from "@/features/docs/use-ade-resolver";
import styles from "./settings.module.css";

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
  const [path, setPath] = useState("");
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get()
      .then((next) => {
        if (!live) return;
        setConfig(next);
        setPath(next.binaryPath ?? "");
      })
      // No native core (a browser preview, a test): the card shows the preset as off.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);

  const save = async (preset: "claude" | null, binaryPath: string | null) => {
    setFailure(null);
    try {
      const next = await api.set(preset, binaryPath);
      setConfig(next);
      setPath(next.binaryPath ?? "");
      window.dispatchEvent(new Event(ADE_CONFIG_CHANGED));
    } catch (error) {
      setFailure(typeof error === "string" ? error : t("ade.saveFailed"));
    }
  };

  return (
    <Card title={t("ade.title")} description={t("ade.description")}>
      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="ade-binary">
            {t("ade.binaryLabel")}
          </label>
          <p className={styles.hint}>{t("ade.binaryHint")}</p>
        </div>
        <TextField
          id="ade-binary"
          value={path}
          placeholder="/usr/local/bin/claude"
          onChange={(event) => setPath(event.target.value)}
        />
      </div>
      <div className={styles.row}>
        <span className={styles.hint}>
          {config?.preset === "claude" ? t("ade.enabled") : t("ade.disabled")}
        </span>
        <div>
          <Button
            variant="primary"
            disabled={path.trim() === ""}
            onClick={() => void save("claude", path.trim())}
          >
            {t("ade.save")}
          </Button>{" "}
          <Button variant="ghost" onClick={() => void save(null, null)}>
            {t("ade.clear")}
          </Button>
        </div>
      </div>
      {failure === null ? null : <p role="alert">{failure}</p>}
    </Card>
  );
}
