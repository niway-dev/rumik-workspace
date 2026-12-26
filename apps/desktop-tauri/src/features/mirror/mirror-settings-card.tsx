import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { useTranslations } from "@rumik/i18n";
import type { MirrorAttention } from "@rumik/application/docs";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, SettingsGroup, SettingsRow } from "@rumik/web-ui";
import { DirtyField } from "@/features/settings/dirty-field";
import { useMirror } from "./mirror-sync-provider";

/** What the notice copies: install the CLI and its skill, then let `doctor` say what is missing. */
export const CLI_SETUP_COMMAND = "bun add -g rumik-cli && rumik skill install && rumik doctor";

const styles = stylex.create({
  actions: { display: "flex", gap: "4px" },
  block: { display: "block", marginBlockStart: "4px" },
  command: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    marginBlock: "8px",
    overflowWrap: "anywhere",
    padding: "6px 8px",
  },
  report: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink3,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    padding: "12px 16px",
  },
  text: { margin: 0 },
  attentionTitle: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600, margin: "8px 0 4px" },
  list: { margin: 0, paddingInlineStart: "18px" },
  path: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.mono },
  alert: { color: v5.danger },
});

/**
 * The Docs page: the desktop `.md` mirror (Layer 7.6, choose the folder, see what the last pass
 * did and list the files that need a person) and how to give an agent the CLI instead. The folder is typed as an absolute path, like the AI CLI binary:
 * the Rust core canonicalizes it and refuses one that does not exist.
 */
export function MirrorSettingsCard() {
  const t = useTranslations();
  const row = useTranslations("settingsRegistry.settings");
  const groups = useTranslations("settingsDesktop.groups");
  const mirror = useMirror();
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const save = async (next: string | null): Promise<boolean> => {
    setFailure(null);
    try {
      await mirror.setRoot(next);
      return true;
    } catch (error) {
      setFailure(typeof error === "string" ? error : t("mirror.saveFailed"));
      return false;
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
  const failed = mirror.error !== null || failure !== null;
  return (
    <>
      <SettingsGroup title={groups("mirror")} scope="device">
        <SettingsRow
          settingId="mirror-folder"
          htmlFor="mirror-folder"
          label={row("mirror-folder.label")}
          hint={row("mirror-folder.hint")}
        >
          <DirtyField
            id="mirror-folder"
            stored={mirror.root ?? ""}
            placeholder="/home/me/rumik"
            saveLabel={t("mirror.save")}
            onSave={save}
          />
        </SettingsRow>
        <SettingsRow
          settingId="mirror-sync"
          label={row("mirror-sync.label")}
          hint={
            <>
              {row("mirror-sync.hint")}
              <span {...stylex.props(styles.block)}>{t(`mirror.status.${mirror.status}`)}</span>
            </>
          }
        >
          <span {...stylex.props(styles.actions)}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={mirror.root === null}
              onClick={() => void save(null)}
            >
              {t("mirror.turnOff")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mirror.status !== "idle"}
              onClick={() => void mirror.syncNow()}
            >
              {t("mirror.syncNow")}
            </Button>
          </span>
        </SettingsRow>
        {failed || report !== null ? (
          <div {...stylex.props(styles.report)}>
            {mirror.error === null ? null : (
              <p role="alert" {...stylex.props(styles.text, styles.alert)}>
                {t("mirror.error", { message: mirror.error })}
              </p>
            )}
            {failure === null ? null : (
              <p role="alert" {...stylex.props(styles.text, styles.alert)}>
                {failure}
              </p>
            )}
            {report === null ? null : (
              <p {...stylex.props(styles.text)}>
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
                <h3 {...stylex.props(styles.attentionTitle)}>{t("mirror.attentionTitle")}</h3>
                <ul {...stylex.props(styles.list)}>
                  {report.attention.map((item, index) => (
                    <li key={`${item.path}:${item.reason}:${index}`}>
                      <code {...stylex.props(styles.path)}>{item.path}</code>: {reasonOf(item)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={groups("agentsCli")} scope="device">
        <aside aria-label={t("mirror.cli.title")}>
          <SettingsRow
            settingId="rumik-cli"
            label={row("rumik-cli.label")}
            hint={
              <>
                {t("mirror.cli.body")}
                <code {...stylex.props(styles.command)}>{CLI_SETUP_COMMAND}</code>
                {t("mirror.cli.hint")}
              </>
            }
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void navigator.clipboard?.writeText(CLI_SETUP_COMMAND).then(
                  () => setCopied(true),
                  () => undefined,
                );
              }}
            >
              {copied ? t("mirror.cli.copied") : t("mirror.cli.copy")}
            </Button>
          </SettingsRow>
        </aside>
      </SettingsGroup>
    </>
  );
}
