import { useCallback, useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useLocale, useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { commands, type NoteAudioDto } from "@/bindings";
import { useDictation } from "./dictation/dictation-provider";
import { bucketPeaks, formatBytes, formatDuration, noteAudioUrl } from "./note-audio-model";

export type NoteAudioApi = {
  list(profileKey: string, noteId: string): Promise<NoteAudioDto[]>;
  peaks(profileKey: string, audioId: string): Promise<number[]>;
  remove(profileKey: string, noteId: string): Promise<unknown>;
};

const tauriNoteAudioApi: NoteAudioApi = {
  list: (profileKey, noteId) => commands.noteAudioList(profileKey, noteId),
  peaks: (profileKey, audioId) => commands.noteAudioPeaks(profileKey, audioId),
  remove: (profileKey, noteId) => commands.noteAudioDelete(profileKey, noteId),
};

const styles = stylex.create({
  region: {
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    margin: "8px 0",
    padding: "10px 12px",
  },
  part: { display: "flex", flexDirection: "column", gap: "4px" },
  caption: { color: v5.ink2, fontSize: "13px" },
  wave: { color: v5.ink2, height: "28px", width: "100%" },
  audio: { width: "100%" },
  error: { color: v5.danger, fontSize: "13px", margin: 0 },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
});

const reasonOf = (error: unknown): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : String(error);

/** Decorative: the `<audio>` element is the control, so the drawing is hidden from assistive tech. */
function Waveform({ peaks }: { peaks: readonly number[] }) {
  const bars = bucketPeaks(peaks);
  if (bars.length === 0) return null;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={`0 0 ${bars.length} 100`}
      preserveAspectRatio="none"
      {...stylex.props(styles.wave)}
    >
      {bars.map((height, index) => {
        const h = Math.max(2, height * 100);
        return (
          <rect
            key={index}
            x={index}
            y={(100 - h) / 2}
            width={0.7}
            height={h}
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}

function AudioPart({
  part,
  profileKey,
  api,
}: {
  part: NoteAudioDto;
  profileKey: string;
  api: NoteAudioApi;
}) {
  const t = useTranslations("noteAudio");
  const locale = useLocale();
  const [peaks, setPeaks] = useState<number[]>([]);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    if (!part.hasPeaks) return;
    let live = true;
    api
      .peaks(profileKey, part.audioId)
      .then((next) => {
        if (live) setPeaks(next);
      })
      // The waveform is decoration: without it the player still works.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, profileKey, part.audioId, part.hasPeaks]);

  const number = part.partIndex + 1;
  const details = [
    t("part", { number }),
    part.durationMs === null ? null : formatDuration(part.durationMs),
    part.bytes === null ? null : formatBytes(part.bytes),
    part.expiresAt === null
      ? t("kept")
      : t("expires", { date: new Date(part.expiresAt).toLocaleDateString(locale) }),
  ].filter((entry): entry is string => entry !== null);

  return (
    <li {...stylex.props(styles.part)}>
      <span {...stylex.props(styles.caption)}>{details.join(" · ")}</span>
      <Waveform peaks={peaks} />
      <audio
        controls
        preload="none"
        aria-label={t("audioLabel", { number })}
        src={noteAudioUrl(part.audioId)}
        onError={() => setBroken(true)}
        {...stylex.props(styles.audio)}
      />
      {broken ? (
        <p role="status" {...stylex.props(styles.error)}>
          {t("unavailable")}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The saved audio of a note: one player per live part, a waveform from the stored peaks, and a
 * delete that keeps the text. It renders nothing for a note without audio. Only audio ids reach the
 * DOM (the player URL is `rumik-audio:`); the Rust core resolves the file.
 */
export function NoteAudio({
  noteId,
  profileKey,
  api = tauriNoteAudioApi,
}: {
  noteId: string;
  profileKey: string | null;
  api?: NoteAudioApi;
}) {
  const t = useTranslations("noteAudio");
  const { snapshot } = useDictation();
  const dictating =
    snapshot.phase !== "idle" && (snapshot.noteId === noteId || snapshot.targetNoteId === noteId);
  const [parts, setParts] = useState<NoteAudioDto[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (profileKey === null) return [];
    try {
      return await api.list(profileKey, noteId);
    } catch {
      // No native core (a browser preview), or the replica is closed: no audio to show.
      return [];
    }
  }, [api, profileKey, noteId]);

  // Loads on open, and again when dictation on this note starts or stops: a stop saves a part.
  useEffect(() => {
    let live = true;
    void refresh().then((next) => {
      if (live) setParts(next);
    });
    return () => {
      live = false;
    };
  }, [refresh, dictating]);

  useEffect(() => {
    if (dictating) setConfirming(false);
  }, [dictating]);

  if (parts.length === 0 || profileKey === null) return null;

  const remove = async () => {
    setFailure(null);
    try {
      await api.remove(profileKey, noteId);
      setConfirming(false);
      setParts(await refresh());
    } catch (error) {
      setFailure(t("deleteFailed", { reason: reasonOf(error) }));
    }
  };

  return (
    <section aria-label={t("region")} {...stylex.props(styles.region)}>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
        {parts.map((part) => (
          <AudioPart key={part.audioId} part={part} profileKey={profileKey} api={api} />
        ))}
      </ul>
      <div {...stylex.props(styles.actions)}>
        {confirming ? (
          <>
            <span
              role="alertdialog"
              aria-label={t("confirmText")}
              {...stylex.props(styles.caption)}
            >
              {t("confirmText")}
            </span>
            <button type="button" disabled={dictating} onClick={() => void remove()}>
              {t("confirm")}
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              {t("keep")}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={dictating}
            title={dictating ? t("deleteBusy") : undefined}
            onClick={() => setConfirming(true)}
          >
            {t("delete")}
          </button>
        )}
      </div>
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {failure}
        </p>
      )}
    </section>
  );
}
