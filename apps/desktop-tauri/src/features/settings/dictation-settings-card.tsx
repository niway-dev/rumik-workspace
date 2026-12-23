import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import {
  commands,
  type DictationSettings,
  type DictationSettingsPatch,
  type InstallStatus,
  type ModelStatus,
  type Retention,
  type SttStatus,
  type SystemAudioSupport,
} from "@/bindings";
import { formatBytes } from "@/features/notes/note-audio-model";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { Select } from "@/ui/select";
import styles from "./settings.module.css";

export type DictationSettingsApi = {
  getSettings(): Promise<DictationSettings>;
  setSettings(patch: DictationSettingsPatch): Promise<DictationSettings>;
  status(): Promise<SttStatus>;
  install(modelId: string): Promise<unknown>;
  cancelInstall(): Promise<unknown>;
  /** Whether this machine can capture system audio; reading it keeps no device open. */
  meetingSupport(): Promise<SystemAudioSupport>;
};

const tauriApi: DictationSettingsApi = {
  getSettings: () => commands.dictationGetSettings(),
  setSettings: (patch) => commands.dictationSetSettings(patch),
  status: () => commands.sttStatus(),
  install: (modelId) => commands.sttInstall(modelId),
  cancelInstall: () => commands.sttCancelInstall(),
  meetingSupport: () => commands.meetingSupport(),
};

const RETENTIONS = [
  { value: "30d", label: "retention30d" },
  { value: "90d", label: "retention90d" },
  { value: "manual", label: "retentionManual" },
] as const satisfies readonly { value: Retention; label: string }[];

const NO_CHANGE: DictationSettingsPatch = {
  enabled: null,
  modelId: null,
  saveAudio: null,
  retention: null,
  meetingEnabled: null,
  meetingConsentAccepted: null,
  silenceAutoStop: null,
};

const reasonOf = (error: unknown): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : String(error);

const isRunning = (install: InstallStatus | null): boolean =>
  install !== null && install.error === null && !install.cancelled;

/**
 * Dictation settings (`docs/features/notes.md`). Everything is opt-in: opening the card or turning
 * dictation on reads state only. A download starts from the Install button alone, after the size is
 * shown, and the card polls the install status only while one runs.
 */
export function DictationSettingsCard({
  api = tauriApi,
  pollMs = 1000,
}: {
  api?: DictationSettingsApi;
  pollMs?: number;
}) {
  const t = useTranslations("dictationSettings");
  const [settings, setSettings] = useState<DictationSettings | null>(null);
  const [status, setStatus] = useState<SttStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [support, setSupport] = useState<SystemAudioSupport | null>(null);
  // The member flipped meeting mode on before accepting the participant consent.
  const [askConsent, setAskConsent] = useState(false);
  // Set from the click on Install until the status shows how the install ended.
  const [starting, setStarting] = useState(false);
  const live = useRef(true);
  const selectedId = useRef<string | null>(null);
  selectedId.current = settings?.modelId ?? null;

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api.status();
      if (!live.current) return;
      setStatus(next);
      // Once the status reports the install (running or ended) or the model, it is the truth.
      const selected =
        next.models.find((entry) => entry.id === selectedId.current) ?? next.models[0];
      if (next.install !== null || selected?.installed === true) setStarting(false);
    } catch (error) {
      if (live.current) setFailure(t("statusFailed", { reason: reasonOf(error) }));
    }
  }, [api, t]);

  useEffect(() => {
    live.current = true;
    api
      .getSettings()
      .then((next) => {
        if (live.current) setSettings(next);
      })
      // No native core (a browser preview, a test): the card stays empty.
      .catch(() => {});
    api
      .meetingSupport()
      .then((next) => {
        if (live.current) setSupport(next);
      })
      .catch(() => {});
    void refreshStatus();
    return () => {
      live.current = false;
    };
  }, [api, refreshStatus]);

  const installing = starting || isRunning(status?.install ?? null);
  useEffect(() => {
    if (!installing) return;
    const timer = setInterval(() => {
      // A hidden window does not need the progress; it refreshes when it shows again.
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshStatus();
    }, pollMs);
    return () => clearInterval(timer);
  }, [installing, pollMs, refreshStatus]);

  const write = async (patch: Partial<DictationSettingsPatch>) => {
    setFailure(null);
    setBusy(true);
    try {
      const next = await api.setSettings({ ...NO_CHANGE, ...patch });
      if (live.current) setSettings(next);
    } catch (error) {
      if (!live.current) return;
      setFailure(t("saveFailed", { reason: reasonOf(error) }));
      // The switches show what is stored, whatever the write did.
      api
        .getSettings()
        .then((stored) => live.current && setSettings(stored))
        .catch(() => {});
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const model: ModelStatus | undefined =
    status === null
      ? undefined
      : (status.models.find((entry) => entry.id === settings?.modelId) ?? status.models[0]);

  const install = async () => {
    if (model === undefined) return;
    setFailure(null);
    setStarting(true);
    try {
      await api.install(model.id);
      await refreshStatus();
    } catch (error) {
      setStarting(false);
      setFailure(t("installFailed", { reason: reasonOf(error) }));
    }
  };

  const cancel = async () => {
    try {
      await api.cancelInstall();
    } catch (error) {
      setFailure(t("installFailed", { reason: reasonOf(error) }));
    }
    setStarting(false);
    await refreshStatus();
  };

  if (settings === null) return null;
  const runnable = status !== null && status.supported && model !== undefined && model.supported;
  const run = status?.install ?? null;
  const progress =
    run !== null && isRunning(run)
      ? {
          phase: t("phaseModel"),
          done: run.doneBytes,
          total: run.totalBytes,
        }
      : null;

  return (
    <Card title={t("title")} description={t("description")}>
      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="dictation-enabled">
            {t("enableLabel")}
          </label>
          <p className={styles.hint}>{t("enableHint")}</p>
        </div>
        <input
          id="dictation-enabled"
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={settings.enabled}
          disabled={busy || (!runnable && !settings.enabled)}
          onChange={(event) => void write({ enabled: event.target.checked })}
        />
      </div>

      <div className={styles.row}>
        <div>
          <span className={styles.label}>{t("modelTitle")}</span>
          {status === null ? null : !status.supported ? (
            <p className={styles.hint}>{t("unsupported")}</p>
          ) : model === undefined ? (
            <p className={styles.hint}>{t("noModel")}</p>
          ) : !model.supported ? (
            <p className={styles.hint}>{t("unsupported")}</p>
          ) : model.installed ? (
            <p className={styles.hint}>{t("installed")}</p>
          ) : (
            <>
              <p className={styles.hint}>
                {model.bytes === null
                  ? t("modelSizeUnknown", { name: model.displayName })
                  : t("modelSize", { name: model.displayName, size: formatBytes(model.bytes) })}
              </p>
              {settings.enabled ? <p className={styles.hint}>{t("needInstall")}</p> : null}
            </>
          )}
          {progress === null ? null : (
            <div role="status">
              <progress
                className={styles.progress}
                aria-label={t("progressLabel")}
                value={progress.done ?? undefined}
                max={progress.total ?? undefined}
              />
              <p className={styles.hint}>
                {progress.done !== null && progress.total !== null
                  ? t("progress", {
                      phase: progress.phase,
                      done: formatBytes(progress.done),
                      total: formatBytes(progress.total),
                    })
                  : t("progressUnknown", { phase: progress.phase })}
              </p>
            </div>
          )}
          {run === null || isRunning(run) ? null : (
            <p className={styles.hint}>
              {run.cancelled
                ? t("installCancelled")
                : t("installFailed", { reason: run.error ?? "" })}
            </p>
          )}
        </div>
        <div className={styles.stack}>
          {installing ? (
            <Button variant="ghost" onClick={() => void cancel()}>
              {t("cancel")}
            </Button>
          ) : model !== undefined && runnable && !model.installed ? (
            <Button variant="primary" onClick={() => void install()}>
              {run !== null ? t("resume") : t("install")}
            </Button>
          ) : null}
        </div>
      </div>

      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="dictation-save-audio">
            {t("saveAudioLabel")}
          </label>
          <p className={styles.hint}>{t("saveAudioHint")}</p>
        </div>
        <input
          id="dictation-save-audio"
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={settings.saveAudio}
          disabled={busy}
          onChange={(event) => void write({ saveAudio: event.target.checked })}
        />
      </div>

      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="dictation-silence-auto-stop">
            {t("silenceAutoStopLabel")}
          </label>
          <p className={styles.hint}>{t("silenceAutoStopHint")}</p>
        </div>
        <input
          id="dictation-silence-auto-stop"
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={settings.silenceAutoStop !== false}
          disabled={busy}
          onChange={(event) => void write({ silenceAutoStop: event.target.checked })}
        />
      </div>

      <div className={styles.row}>
        <label className={styles.label} htmlFor="dictation-retention">
          {t("retentionLabel")}
        </label>
        <Select
          id="dictation-retention"
          value={settings.retention}
          disabled={busy || !settings.saveAudio}
          onChange={(event) => {
            const next = RETENTIONS.find((entry) => entry.value === event.target.value);
            if (next !== undefined) void write({ retention: next.value });
          }}
        >
          {RETENTIONS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {t(entry.label)}
            </option>
          ))}
        </Select>
      </div>

      <div className={styles.row}>
        <div>
          <label className={styles.label} htmlFor="meeting-enabled">
            {t("meetingEnableLabel")}
          </label>
          <p className={styles.hint}>{t("meetingEnableHint")}</p>
          {settings.enabled ? null : <p className={styles.hint}>{t("meetingNeedsDictation")}</p>}
          {support === null || support.supported ? null : (
            <p className={styles.hint}>
              {t("meetingUnsupported", { reason: support.reason ?? "" })}
            </p>
          )}
        </div>
        <input
          id="meeting-enabled"
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={settings.meetingEnabled}
          disabled={
            busy ||
            (!settings.meetingEnabled &&
              (!settings.enabled || (support !== null && !support.supported)))
          }
          onChange={(event) => {
            if (!event.target.checked) {
              setAskConsent(false);
              void write({ meetingEnabled: false });
            } else if (settings.meetingConsentAccepted) {
              void write({ meetingEnabled: true });
            } else {
              // The consent comes first: nothing is written until it is accepted.
              setAskConsent(true);
            }
          }}
        />
      </div>

      {askConsent && !settings.meetingConsentAccepted ? (
        <div className={styles.notice} role="note">
          <p className={styles.noticeTitle}>{t("meetingConsentTitle")}</p>
          <p className={styles.hint}>{t("meetingConsentBody")}</p>
          <div className={styles.stack}>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                setAskConsent(false);
                void write({ meetingConsentAccepted: true, meetingEnabled: true });
              }}
            >
              {t("meetingConsentAccept")}
            </Button>
            <Button variant="ghost" onClick={() => setAskConsent(false)}>
              {t("meetingConsentDecline")}
            </Button>
          </div>
        </div>
      ) : null}

      {settings.meetingEnabled ? (
        <>
          <p className={styles.hint}>{t("meetingHeadphones")}</p>
          <p className={styles.hint}>{t("meetingPermissionHint")}</p>
        </>
      ) : null}

      {settings.meetingConsentAccepted ? (
        <div className={styles.row}>
          <p className={styles.hint}>{t("meetingConsentAccepted")}</p>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void write({ meetingConsentAccepted: false })}
          >
            {t("meetingConsentWithdraw")}
          </Button>
        </div>
      ) : null}

      <p className={styles.hint}>{t("microphoneHint")}</p>
      {failure === null ? null : <p role="alert">{failure}</p>}
    </Card>
  );
}
