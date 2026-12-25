import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, Keycap, SettingsGroup, SettingsRow } from "@rumik/web-ui";
import { setCapturingShortcut } from "@/lib/shortcut-capture";
import { commands, type ShortcutAction, type ShortcutsReport } from "@/bindings";
import { acceleratorFromKeyEvent, fallbackCommand, fallbackEntries } from "./shortcuts-model";
import { globalShortcutSettingId } from "./settings-copy";

const styles = stylex.create({
  state: { display: "block", fontFeatureSettings: '"tnum"', marginBlockStart: "4px" },
  failed: { color: v5.danger },
  actions: { alignItems: "center", display: "flex", gap: "4px" },
  keys: { display: "flex", gap: "4px", marginInlineEnd: "8px" },
  unset: { color: v5.ink3, fontSize: typeScale.label, marginInlineEnd: "8px" },
  notice: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    padding: "14px 16px",
  },
  noticeTitle: { fontSize: typeScale.ui, fontWeight: 600, margin: 0 },
  noticeBody: { color: v5.ink3, fontSize: typeScale.label, lineHeight: 1.5, margin: "4px 0 0" },
  command: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
    marginBlockStart: "8px",
    overflowX: "auto",
    padding: "6px 8px",
    whiteSpace: "pre",
  },
  alert: { color: v5.danger, fontSize: typeScale.label, margin: 0, padding: "0 16px 12px" },
});

type ShortcutsApi = {
  get(): Promise<ShortcutsReport>;
  set(action: ShortcutAction, accelerator: string | null): Promise<ShortcutsReport>;
  reset(action: ShortcutAction): Promise<ShortcutsReport>;
  /** Hands the combinations back to the OS while a new one is being pressed. */
  pause(): Promise<void>;
  resume(): Promise<ShortcutsReport>;
};

const tauriShortcutsApi: ShortcutsApi = {
  get: () => commands.shortcutsGet(),
  set: (action, accelerator) => commands.shortcutsSet(action, accelerator),
  reset: (action) => commands.shortcutsReset(action),
  pause: async () => {
    await commands.shortcutsPause();
  },
  resume: () => commands.shortcutsResume(),
};

/**
 * The Quick Notes global shortcuts (`docs/features/notes.md`). The Rust core registers them and
 * reports what the OS did; on Wayland, or when the OS refuses one, the group lists the
 * `rumik://notes/*` commands to bind in the desktop's own keyboard settings.
 */
export function ShortcutsSettingsCard({ api = tauriShortcutsApi }: { api?: ShortcutsApi }) {
  const t = useTranslations();
  const [report, setReport] = useState<ShortcutsReport | null>(null);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get()
      .then((next) => {
        if (live) setReport(next);
      })
      // No native core (a browser preview, a test): the group stays empty.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);

  const run = async (change: () => Promise<ShortcutsReport>) => {
    setFailure(null);
    try {
      setReport(await change());
    } catch (error) {
      setFailure(typeof error === "string" ? error : t("shortcuts.saveFailed"));
    }
  };

  useEffect(() => {
    if (recording === null) return;
    const action = recording;
    // See "Shortcuts and the Quick Note entry" in `docs/features/notes.md`.
    setCapturingShortcut(true);
    void api.pause().catch(() => {});
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setRecording(null);
        return;
      }
      const accelerator = acceleratorFromKeyEvent(event);
      if (accelerator === null) return;
      event.preventDefault();
      setRecording(null);
      void run(() => api.set(action, accelerator));
    };
    // `docs/features/notes.md`: the Rust core also ends the pause when the window loses focus or hides.
    const cancel = () => setRecording(null);
    window.addEventListener("keydown", onKeyDown, true);
    const repause = () => void api.pause().catch(() => {});
    window.addEventListener("focus", repause);
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("focus", repause);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
      setCapturingShortcut(false);
      void api
        .resume()
        .then((next) => setReport(next))
        .catch(() => {});
      window.removeEventListener("keydown", onKeyDown, true);
    };
    // `run` only closes over setters and `api`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, api]);

  if (report === null) return null;
  const fallback = fallbackEntries(report);

  return (
    <SettingsGroup title={t("settingsDesktop.groups.anyApp")} scope="device">
      {report.entries.map((entry) => {
        const label = t(`shortcuts.actions.${entry.action}.label`);
        return (
          <SettingsRow
            key={entry.action}
            settingId={globalShortcutSettingId(entry.action)}
            label={label}
            hint={
              <>
                {t(`shortcuts.actions.${entry.action}.hint`)}
                {recording === entry.action || entry.accelerator !== null ? (
                  <span
                    {...stylex.props(styles.state, entry.state === "unavailable" && styles.failed)}
                    title={entry.detail ?? undefined}
                  >
                    {recording === entry.action
                      ? t("shortcuts.recording")
                      : t(`shortcuts.states.${entry.state}`)}
                  </span>
                ) : null}
              </>
            }
          >
            <span {...stylex.props(styles.actions)}>
              {entry.accelerator === null ? (
                <span {...stylex.props(styles.unset)}>{t("shortcuts.notSet")}</span>
              ) : (
                <span {...stylex.props(styles.keys)} role="group" aria-label={entry.accelerator}>
                  {entry.accelerator.split("+").map((key) => (
                    <Keycap key={key}>{key}</Keycap>
                  ))}
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                aria-label={`${t("shortcuts.change")}: ${label}`}
                onClick={() => setRecording(entry.action)}
              >
                {t("shortcuts.change")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${t("shortcuts.clear")}: ${label}`}
                disabled={entry.accelerator === null}
                onClick={() => void run(() => api.set(entry.action, null))}
              >
                {t("shortcuts.clear")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${t("shortcuts.reset")}: ${label}`}
                disabled={entry.accelerator === entry.defaultAccelerator}
                onClick={() => void run(() => api.reset(entry.action))}
              >
                {t("shortcuts.reset")}
              </Button>
            </span>
          </SettingsRow>
        );
      })}
      {fallback.length === 0 ? null : (
        <div {...stylex.props(styles.notice)} role="note">
          <p {...stylex.props(styles.noticeTitle)}>
            {report.wayland
              ? t("shortcuts.fallbackWaylandTitle")
              : t("shortcuts.fallbackConflictTitle")}
          </p>
          <p {...stylex.props(styles.noticeBody)}>
            {report.wayland
              ? t("shortcuts.fallbackWaylandBody")
              : t("shortcuts.fallbackConflictBody")}
          </p>
          {fallback.map((entry) => (
            <code key={entry.action} {...stylex.props(styles.command)}>
              {report.wayland ? fallbackCommand(entry) : entry.deepLink}
            </code>
          ))}
        </div>
      )}
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.alert)}>
          {failure}
        </p>
      )}
    </SettingsGroup>
  );
}
