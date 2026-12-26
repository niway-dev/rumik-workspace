import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { SettingsGroup, SettingsRow } from "@rumik/web-ui";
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
import {
  Alert,
  Button,
  Chip,
  LimitsTable,
  ListSelect,
  Note,
  Notice,
  NoticeButtons,
  Progress,
  Switch,
} from "./dictation-settings-parts";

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
  { value: "7d", label: "retention7d" },
  { value: "30d", label: "retention30d" },
  { value: "90d", label: "retention90d" },
  { value: "manual", label: "retentionManual" },
] as const satisfies readonly { value: Retention; label: string }[];

/**
 * The silence limits the table shows, in minutes. They mirror the defaults of `ServiceConfig` in
 * `src-tauri/src/dictation/service.rs` (`voice_silence_*`, `meeting_silence_*`,
 * `paused_auto_stop`); change both together. A paused recording has no warning.
 */
const SILENCE_LIMITS_MIN = {
  voice: { warn: 5, stop: 10 },
  meeting: { warn: 15, stop: 20 },
  paused: { warn: null, stop: 60 },
} as const;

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
 * The Notes page: dictation, saved audio and meetings (`docs/features/notes.md`). Everything is
 * opt-in: opening the page or turning dictation on reads state only. A download starts from the
 * Install button alone, after the size is shown, and the status is polled only while one runs.
 */
export function DictationSettingsCard({
  api = tauriApi,
  pollMs = 1000,
}: {
  api?: DictationSettingsApi;
  pollMs?: number;
}) {
  const t = useTranslations("dictationSettings");
  const row = useTranslations("settingsRegistry.settings");
  const groups = useTranslations("settingsDesktop.groups");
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
      // No native core (a browser preview, a test): the page stays empty.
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

  const off = !settings.enabled;
  const autoStop = settings.silenceAutoStop !== false;
  const meetingUnavailable = support !== null && !support.supported;
  // With dictation off nothing below it can be turned on, but what is on can still be turned
  // off, and consent can always be withdrawn.
  const waiting = (checked: boolean) => busy || (off && !checked);
  const minutes = (value: number | null) =>
    value === null ? t("limitNoWarning") : t("limitMinutes", { minutes: value });
  const limits = (["voice", "meeting", "paused"] as const).map((kind) => ({
    name: t(kind === "voice" ? "limitVoice" : kind === "meeting" ? "limitMeeting" : "limitPaused"),
    warn: minutes(SILENCE_LIMITS_MIN[kind].warn),
    stop: autoStop ? minutes(SILENCE_LIMITS_MIN[kind].stop) : t("limitNever"),
  }));
  const retentionHint = !settings.saveAudio
    ? t("retentionHintOff")
    : settings.retention === "manual"
      ? t("retentionHintManual")
      : t("retentionHint");

  return (
    <>
      <SettingsGroup title={groups("dictation")} scope="device">
        <SettingsRow settingId="dictation" label={t("enableLabel")} hint={row("dictation.hint")}>
          <Switch
            label={t("enableLabel")}
            checked={settings.enabled}
            disabled={!runnable && !settings.enabled}
            blocked={busy}
            onToggle={(next) => void write({ enabled: next })}
          />
        </SettingsRow>
        <SettingsRow
          settingId="speech-model"
          label={t("modelTitle")}
          hint={
            <>
              {status === null ? null : !status.supported ? (
                <Note>{t("unsupported")}</Note>
              ) : model === undefined ? (
                <Note>{t("noModel")}</Note>
              ) : !model.supported ? (
                <Note>{t("unsupported")}</Note>
              ) : model.installed ? (
                <Note>{t("modelRunsHere")}</Note>
              ) : (
                <>
                  <Note>
                    {model.bytes === null
                      ? t("modelSizeUnknown", { name: model.displayName })
                      : t("modelSize", {
                          name: model.displayName,
                          size: formatBytes(model.bytes),
                        })}
                  </Note>
                  {settings.enabled ? <Note>{t("needInstall")}</Note> : null}
                </>
              )}
              {progress === null ? null : (
                <span role="status">
                  <Progress
                    label={t("progressLabel")}
                    value={progress.done ?? undefined}
                    max={progress.total ?? undefined}
                  />
                  <Note>
                    {progress.done !== null && progress.total !== null
                      ? t("progress", {
                          phase: progress.phase,
                          done: formatBytes(progress.done),
                          total: formatBytes(progress.total),
                        })
                      : t("progressUnknown", { phase: progress.phase })}
                  </Note>
                </span>
              )}
              {run === null || isRunning(run) ? null : (
                <Note>
                  {run.cancelled
                    ? t("installCancelled")
                    : t("installFailed", { reason: run.error ?? "" })}
                </Note>
              )}
            </>
          }
        >
          {installing ? (
            <Button onClick={() => void cancel()}>{t("cancel")}</Button>
          ) : model !== undefined && runnable && !model.installed ? (
            <Button solid onClick={() => void install()}>
              {run !== null ? t("resume") : t("install")}
            </Button>
          ) : model?.installed === true && runnable ? (
            <Chip>{t("installed")}</Chip>
          ) : null}
        </SettingsRow>
        <SettingsRow
          settingId="microphone"
          label={t("microphoneTitle")}
          hint={t("microphoneHint")}
        />
      </SettingsGroup>

      <SettingsGroup title={groups("silence")} scope="device">
        <SettingsRow
          settingId="silence-auto-stop"
          label={t("silenceAutoStopLabel")}
          hint={t("silenceAutoStopHint")}
        >
          <Switch
            label={t("silenceAutoStopLabel")}
            checked={autoStop}
            blocked={waiting(autoStop)}
            muted={off}
            onToggle={(next) => void write({ silenceAutoStop: next })}
          />
        </SettingsRow>
        <LimitsTable headers={[t("limitsWarnsAfter"), t("limitsStopsAfter")]} rows={limits} />
      </SettingsGroup>

      <SettingsGroup title={groups("savedAudio")} scope="device">
        <SettingsRow settingId="save-audio" label={t("saveAudioLabel")} hint={t("saveAudioHint")}>
          <Switch
            label={t("saveAudioLabel")}
            checked={settings.saveAudio}
            blocked={waiting(settings.saveAudio)}
            muted={off}
            onToggle={(next) => void write({ saveAudio: next })}
          />
        </SettingsRow>
        <SettingsRow settingId="audio-retention" label={t("retentionLabel")} hint={retentionHint}>
          <ListSelect
            label={t("retentionLabel")}
            value={settings.retention}
            blocked={busy || !settings.saveAudio || off}
            options={RETENTIONS.map((entry) => ({ value: entry.value, label: t(entry.label) }))}
            onChange={(next) => void write({ retention: next })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={groups("meetings")} scope="device">
        <SettingsRow
          settingId="meeting-mode"
          label={t("meetingEnableLabel")}
          hint={
            <>
              <Note>{t("meetingEnableHint")}</Note>
              {settings.enabled ? null : <Note>{t("meetingNeedsDictation")}</Note>}
              {support === null || support.supported ? null : (
                <Note>{t("meetingUnsupported", { reason: support.reason ?? "" })}</Note>
              )}
            </>
          }
        >
          <Switch
            label={t("meetingEnableLabel")}
            checked={settings.meetingEnabled}
            disabled={!settings.meetingEnabled && meetingUnavailable}
            blocked={waiting(settings.meetingEnabled)}
            muted={off}
            onToggle={(next) => {
              if (!next) {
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
        </SettingsRow>

        {askConsent && !settings.meetingConsentAccepted ? (
          <Notice title={t("meetingConsentTitle")}>
            <Note>{t("meetingConsentBody")}</Note>
            <NoticeButtons>
              <Button
                solid
                blocked={busy}
                onClick={() => {
                  setAskConsent(false);
                  void write({ meetingConsentAccepted: true, meetingEnabled: true });
                }}
              >
                {t("meetingConsentAccept")}
              </Button>
              <Button onClick={() => setAskConsent(false)}>{t("meetingConsentDecline")}</Button>
            </NoticeButtons>
          </Notice>
        ) : null}

        <SettingsRow
          settingId="recording-consent"
          label={row("recording-consent.label")}
          hint={
            <>
              <Note>
                {settings.meetingConsentAccepted
                  ? t("meetingConsentAccepted")
                  : row("recording-consent.hint")}
              </Note>
              {settings.meetingEnabled ? (
                <>
                  <Note>{t("meetingHeadphones")}</Note>
                  <Note>{t("meetingPermissionHint")}</Note>
                </>
              ) : null}
            </>
          }
        >
          {settings.meetingConsentAccepted ? (
            <Button blocked={busy} onClick={() => void write({ meetingConsentAccepted: false })}>
              {t("meetingConsentWithdraw")}
            </Button>
          ) : null}
        </SettingsRow>
      </SettingsGroup>
      {failure === null ? null : <Alert>{failure}</Alert>}
    </>
  );
}
