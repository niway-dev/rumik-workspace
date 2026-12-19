import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { setCapturingShortcut } from "@/lib/shortcut-capture";
import { commands, type ShortcutAction, type ShortcutsReport } from "@/bindings";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { acceleratorFromKeyEvent, fallbackCommand, fallbackEntries } from "./shortcuts-model";
import styles from "./settings.module.css";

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
 * reports what the OS did; on Wayland, or when the OS refuses one, the card lists the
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
      // No native core (a browser preview, a test): the card stays empty.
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
    // The core may have ended the pause while the webview missed `blur`: pause again on return.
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
    <Card title={t("shortcuts.title")} description={t("shortcuts.description")}>
      {report.entries.map((entry) => (
        <div key={entry.action} className={styles.row}>
          <div>
            <span className={styles.label}>{t(`shortcuts.actions.${entry.action}.label`)}</span>
            <p className={styles.hint}>{t(`shortcuts.actions.${entry.action}.hint`)}</p>
            <p className={styles.hint} title={entry.detail ?? undefined}>
              {recording === entry.action
                ? t("shortcuts.recording")
                : entry.accelerator === null
                  ? t("shortcuts.notSet")
                  : `${entry.accelerator} · ${t(`shortcuts.states.${entry.state}`)}`}
            </p>
          </div>
          <div>
            <Button
              variant="primary"
              aria-label={`${t("shortcuts.change")}: ${t(`shortcuts.actions.${entry.action}.label`)}`}
              onClick={() => setRecording(entry.action)}
            >
              {t("shortcuts.change")}
            </Button>{" "}
            <Button
              variant="ghost"
              aria-label={`${t("shortcuts.clear")}: ${t(`shortcuts.actions.${entry.action}.label`)}`}
              disabled={entry.accelerator === null}
              onClick={() => void run(() => api.set(entry.action, null))}
            >
              {t("shortcuts.clear")}
            </Button>{" "}
            <Button
              variant="ghost"
              aria-label={`${t("shortcuts.reset")}: ${t(`shortcuts.actions.${entry.action}.label`)}`}
              disabled={entry.accelerator === entry.defaultAccelerator}
              onClick={() => void run(() => api.reset(entry.action))}
            >
              {t("shortcuts.reset")}
            </Button>
          </div>
        </div>
      ))}
      {fallback.length === 0 ? null : (
        <div className={styles.notice} role="note">
          <p className={styles.noticeTitle}>
            {report.wayland
              ? t("shortcuts.fallbackWaylandTitle")
              : t("shortcuts.fallbackConflictTitle")}
          </p>
          <p className={styles.hint}>
            {report.wayland
              ? t("shortcuts.fallbackWaylandBody")
              : t("shortcuts.fallbackConflictBody")}
          </p>
          {fallback.map((entry) => (
            <code key={entry.action} className={styles.noticeCommand}>
              {report.wayland ? fallbackCommand(entry) : entry.deepLink}
            </code>
          ))}
        </div>
      )}
      {failure === null ? null : <p role="alert">{failure}</p>}
    </Card>
  );
}
