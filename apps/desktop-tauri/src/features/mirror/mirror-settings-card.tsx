import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import type { MirrorAttention } from "@rumik/application/docs";
import { Button, Input } from "@rumik/web-ui";
import { TitledCard } from "@/components/titled-card";
import styles from "@/features/settings/settings.module.css";
import { useMirror } from "./mirror-sync-provider";

/** What the notice copies: install the CLI and its skill, then let `doctor` say what is missing. */
export const CLI_SETUP_COMMAND = "bun add -g rumik-cli && rumik skill install && rumik doctor";

/**
 * The desktop `.md` mirror (Layer 7.6): choose the folder, see what the last pass did, and list
 * the files that need a person. The folder is typed as an absolute path, like the AI CLI binary:
 * the Rust core canonicalizes it and refuses one that does not exist.
 */
export function MirrorSettingsCard() {
  const t = useTranslations();
  const mirror = useMirror();
  const [path, setPath] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (mirror.root !== null) setPath(mirror.root);
  }, [mirror.root]);

  const save = async (next: string | null) => {
    setFailure(null);
    try {
      await mirror.setRoot(next);
      if (next === null) setPath("");
    } catch (error) {
      setFailure(typeof error === "string" ? error : t("mirror.saveFailed"));
    }
  };

  const reasonOf = (item: MirrorAttention): string => {
    const detail = item.detail ?? "";
    switch (item.reason) {
      case "conflict":
        return t("mirror.reason.conflict");
      case "draftReadOnly":
        return t("mirror.reason.draftReadOnly");
      case "newDocument":
        return t("mirror.reason.newDocument");
      case "unknownBase":
        return t("mirror.reason.unknownBase");
      case "importError":
        return t("mirror.reason.importError", { detail });
      case "restored":
        return t("mirror.reason.restored");
      case "quarantined":
        return t("mirror.reason.quarantined", { detail });
      case "pathTaken":
        return t("mirror.reason.pathTaken");
      case "skipped":
        return t("mirror.reason.skipped", { detail });
      case "error":
        return t("mirror.reason.error", { detail });
    }
  };

  const report = mirror.report;
  return (
    <TitledCard title={t("mirror.title")} description={t("mirror.description")}>
      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="mirror-folder">
            {t("mirror.folderLabel")}
          </label>
          <p className={styles.hint}>{t("mirror.folderHint")}</p>
        </div>
        <Input
          id="mirror-folder"
          value={path}
          placeholder="/home/me/rumik"
          onChange={(event) => setPath(event.target.value)}
        />
      </div>
      <div className={styles.row}>
        <span className={styles.hint}>{t(`mirror.status.${mirror.status}`)}</span>
        <div>
          <Button
            type="button"
            disabled={path.trim() === "" || path.trim() === mirror.root}
            onClick={() => void save(path.trim())}
          >
            {t("mirror.save")}
          </Button>{" "}
          <Button
            type="button"
            variant="ghost"
            disabled={mirror.status !== "idle"}
            onClick={() => void mirror.syncNow()}
          >
            {t("mirror.syncNow")}
          </Button>{" "}
          <Button
            type="button"
            variant="ghost"
            disabled={mirror.root === null}
            onClick={() => void save(null)}
          >
            {t("mirror.turnOff")}
          </Button>
        </div>
      </div>
      {mirror.error === null ? null : (
        <p role="alert">{t("mirror.error", { message: mirror.error })}</p>
      )}
      {failure === null ? null : <p role="alert">{failure}</p>}
      <aside className={styles.notice} aria-label={t("mirror.cli.title")}>
        <h3 className={styles.noticeTitle}>{t("mirror.cli.title")}</h3>
        <p className={styles.hint}>{t("mirror.cli.body")}</p>
        <code className={styles.noticeCommand}>{CLI_SETUP_COMMAND}</code>
        <p className={styles.hint}>{t("mirror.cli.hint")}</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void navigator.clipboard?.writeText(CLI_SETUP_COMMAND).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
        >
          {copied ? t("mirror.cli.copied") : t("mirror.cli.copy")}
        </Button>
      </aside>
      {report === null ? null : (
        <p className={styles.hint}>
          {t("mirror.summary", {
            exported: report.exported,
            updated: report.updated,
            imported: report.imported,
            restored: report.restored,
            retired: report.retired,
          })}
        </p>
      )}
      {report === null || report.attention.length === 0 ? null : (
        <section aria-label={t("mirror.attentionTitle")}>
          <h3 className={styles.label}>{t("mirror.attentionTitle")}</h3>
          <ul>
            {report.attention.map((item, index) => (
              <li key={`${item.path}:${item.reason}:${index}`}>
                <code>{item.path}</code>: {reasonOf(item)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </TitledCard>
  );
}
