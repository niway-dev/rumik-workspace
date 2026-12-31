import { useCallback, useEffect, useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useLocale, useTranslations } from "@rumik/i18n";
import { useRecordingLabels } from "@rumik/i18n/ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  PlayerRow,
  useRecordingPlayback,
} from "@rumik/web-ui";
import { copyWhenReady } from "@/lib/copy-when-ready";
import { commands, type NoteAudioDto, type RetranscribedLine } from "@/bindings";
import { useDictationSelector } from "./dictation/dictation-provider";
import {
  CHANNEL_MIXES,
  bucketPeaks,
  formatBytes,
  formatDuration,
  noteAudioUrl,
} from "./note-audio-model";

const COPIED_MS = 2000;

export type NoteAudioApi = {
  list(profileKey: string, noteId: string): Promise<NoteAudioDto[]>;
  peaks(profileKey: string, audioId: string): Promise<number[]>;
  remove(profileKey: string, noteId: string): Promise<unknown>;
  /** Transcribes one saved part again on this device. */
  retranscribe(profileKey: string, audioId: string): Promise<RetranscribedLine[]>;
  /** Where a part is stored on this computer; `null` when its file is gone. */
  path(profileKey: string, audioId: string): Promise<string | null>;
};

const tauriNoteAudioApi: NoteAudioApi = {
  list: (profileKey, noteId) => commands.noteAudioList(profileKey, noteId),
  peaks: (profileKey, audioId) => commands.noteAudioPeaks(profileKey, audioId),
  remove: (profileKey, noteId) => commands.noteAudioDelete(profileKey, noteId),
  retranscribe: (profileKey, audioId) => commands.noteAudioRetranscribe(profileKey, audioId),
  path: (profileKey, audioId) => commands.noteAudioPath(profileKey, audioId),
};

const styles = stylex.create({
  region: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    margin: "8px 0",
  },
  line: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "4px 12px",
    justifyContent: "space-between",
    minHeight: "24px",
    paddingBlock: "6px",
    paddingInline: "14px 10px",
  },
  part: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
  },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "4px" },
  caption: { color: v5.ink2, fontSize: typeScale.small },
  wave: {
    boxSizing: "border-box",
    color: v5.ink2,
    display: "block",
    height: "20px",
    paddingInline: "14px",
    width: "100%",
  },
  channels: {
    alignItems: "center",
    display: "flex",
    gap: "4px",
    paddingBlock: "4px",
    paddingInline: "14px",
  },
  channelButton: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    padding: "2px 8px",
  },
  channelSelected: { backgroundColor: v5.dbadge, color: v5.dink },
  error: { color: v5.danger, fontSize: typeScale.ui, margin: 0 },
  partError: { paddingBlock: "0 8px", paddingInline: "14px" },
  header: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
});

const reasonOf = (error: unknown): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : String(error);

/** Decorative: `PlayerRow` is the control, so the drawing is hidden from assistive tech. */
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
  onTranscribe,
  onCopyPath,
}: {
  part: NoteAudioDto;
  profileKey: string;
  api: NoteAudioApi;
  onCopyPath(audioIds: readonly string[]): Promise<void>;
  /** Turns this part into a recording block of the note; without it no such button shows. */
  onTranscribe?(part: NoteAudioDto): Promise<void>;
}) {
  const t = useTranslations("noteAudio");
  const locale = useLocale();
  const [peaks, setPeaks] = useState<number[]>([]);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeFailed, setTranscribeFailed] = useState(false);
  const [pathCopy, setPathCopy] = useState<"copied" | "failed" | null>(null);
  const labels = useRecordingLabels();
  const playable = useMemo(
    () => [
      {
        audioId: part.audioId,
        url: noteAudioUrl(part.audioId),
        durationMs: part.durationMs,
        createdAt: part.createdAt,
        stereo: part.channelMode === "stereo",
        hasPeaks: part.hasPeaks,
      },
    ],
    [part],
  );
  const player = useRecordingPlayback(playable);

  useEffect(() => {
    if (pathCopy !== "copied") return;
    const timer = setTimeout(() => setPathCopy(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [pathCopy]);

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
      <div role="group" aria-label={t("audioLabel", { number })}>
        <div {...stylex.props(styles.line)}>
          <span {...stylex.props(styles.caption)}>{details.join(" · ")}</span>
          <span {...stylex.props(styles.actions)}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() =>
                void onCopyPath([part.audioId]).then(
                  () => setPathCopy("copied"),
                  () => setPathCopy("failed"),
                )
              }
            >
              <span aria-live="polite">
                {pathCopy === "copied" ? t("pathCopied") : t("copyPath")}
              </span>
            </Button>
            {onTranscribe === undefined ? null : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transcribing}
                onClick={() => {
                  setTranscribeFailed(false);
                  setTranscribing(true);
                  void onTranscribe(part)
                    .catch(() => setTranscribeFailed(true))
                    .finally(() => setTranscribing(false));
                }}
              >
                {transcribing ? t("transcribing") : t("transcribe")}
              </Button>
            )}
          </span>
        </div>
        {pathCopy === "failed" ? (
          <p role="alert" {...stylex.props(styles.error, styles.partError)}>
            {t("pathFailed")}
          </p>
        ) : null}
        {transcribeFailed ? (
          <p role="alert" {...stylex.props(styles.error, styles.partError)}>
            {t("transcribeFailed")}
          </p>
        ) : null}
        <Waveform peaks={peaks} />
        {player.stereo ? (
          <div role="group" aria-label={t("channelLabel")} {...stylex.props(styles.channels)}>
            {CHANNEL_MIXES.map((mix) => (
              <button
                key={mix}
                type="button"
                aria-pressed={player.mix === mix}
                onClick={() => player.setMix(mix)}
                {...stylex.props(
                  styles.channelButton,
                  player.mix === mix && styles.channelSelected,
                )}
              >
                {t(mix === "both" ? "channelBoth" : mix === "me" ? "channelMe" : "channelThem")}
              </button>
            ))}
          </div>
        ) : null}
        <PlayerRow player={player} labels={labels} />
        {player.element}
      </div>
    </li>
  );
}

/**
 * The audio this device keeps for a note, read again when dictation on it starts or stops (a stop
 * saves a part). `removeAll` deletes every part of the note; the text stays.
 */
export function useNoteAudio(
  noteId: string,
  profileKey: string | null,
  api: NoteAudioApi = tauriNoteAudioApi,
) {
  const dictating = useDictationSelector(
    (snapshot) =>
      snapshot.phase !== "idle" && (snapshot.noteId === noteId || snapshot.targetNoteId === noteId),
  );
  const [parts, setParts] = useState<NoteAudioDto[]>([]);

  const refresh = useCallback(async () => {
    if (profileKey === null) return [];
    try {
      return await api.list(profileKey, noteId);
    } catch {
      // No native core (a browser preview), or the replica is closed: no audio to show.
      return [];
    }
  }, [api, profileKey, noteId]);

  useEffect(() => {
    let live = true;
    void refresh().then((next) => {
      if (live) setParts(next);
    });
    return () => {
      live = false;
    };
  }, [refresh, dictating]);

  const removeAll = useCallback(async () => {
    if (profileKey === null) return;
    await api.remove(profileKey, noteId);
    setParts(await refresh());
  }, [api, profileKey, noteId, refresh]);

  const peaks = useCallback(
    async (audioId: string) => (profileKey === null ? [] : api.peaks(profileKey, audioId)),
    [api, profileKey],
  );

  const retranscribe = useCallback(
    async (audioId: string) => (profileKey === null ? [] : api.retranscribe(profileKey, audioId)),
    [api, profileKey],
  );

  const paths = useCallback(
    async (audioIds: readonly string[]) => {
      if (profileKey === null) return [];
      const found = await Promise.all(audioIds.map((audioId) => api.path(profileKey, audioId)));
      return found.filter((path): path is string => path !== null);
    },
    [api, profileKey],
  );

  /** Copies the paths of the parts, one per line; rejects when none of their files is left. */
  const copyPaths = useCallback(
    (audioIds: readonly string[]) =>
      copyWhenReady(
        paths(audioIds).then((found) => {
          if (found.length === 0) throw new Error("The audio is no longer on this device.");
          return found.join("\n");
        }),
      ),
    [paths],
  );

  return {
    parts,
    dictating,
    removeAll,
    peaks,
    retranscribe,
    paths,
    copyPaths,
    profileKey,
    api,
  };
}

export type NoteAudioState = ReturnType<typeof useNoteAudio>;

/**
 * The saved audio of a note: one player per live part, a waveform from the stored peaks, and a
 * delete that keeps the text. It renders nothing for a note without audio. Only audio ids reach the
 * DOM (the player URL is `rumik-audio:`); the Rust core resolves the file. `exclude` leaves out the
 * parts a recording block already plays; the delete is note-wide either way.
 */
export function NoteAudioParts({
  audio,
  exclude,
  onTranscribePart,
}: {
  audio: NoteAudioState;
  exclude?: ReadonlySet<string>;
  /** Turns a part no recording block claims into one; without it no such button shows. */
  onTranscribePart?(part: NoteAudioDto): Promise<void>;
}) {
  const t = useTranslations("noteAudio");
  const { dictating, profileKey, api, removeAll, copyPaths } = audio;
  const parts = audio.parts.filter((part) => !exclude?.has(part.audioId));
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (dictating) setConfirming(false);
  }, [dictating]);

  if (parts.length === 0 || profileKey === null) return null;

  const remove = async () => {
    setFailure(null);
    try {
      await removeAll();
      setConfirming(false);
    } catch (error) {
      setFailure(t("deleteFailed", { reason: reasonOf(error) }));
    }
  };

  return (
    <section aria-label={t("region")} {...stylex.props(styles.region)}>
      <div {...stylex.props(styles.line)}>
        <p {...stylex.props(styles.header)}>{t("unlinked")}</p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={dictating}
          title={dictating ? t("deleteBusy") : undefined}
          onClick={() => {
            setFailure(null);
            setConfirming(true);
          }}
        >
          {t("delete")}
        </Button>
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {parts.map((part) => (
          <AudioPart
            key={part.audioId}
            part={part}
            profileKey={profileKey}
            api={api}
            onCopyPath={copyPaths}
            {...(onTranscribePart === undefined ? {} : { onTranscribe: onTranscribePart })}
          />
        ))}
      </ul>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("delete")}</AlertDialogTitle>
            <AlertDialogDescription>{t("confirmText")}</AlertDialogDescription>
          </AlertDialogHeader>
          {failure === null ? null : (
            <p role="alert" {...stylex.props(styles.error)}>
              {failure}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{t("keep")}</AlertDialogCancel>
            <Button type="button" variant="destructive" onClick={() => void remove()}>
              {t("confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {failure === null || confirming ? null : (
        <p role="alert" {...stylex.props(styles.error, styles.partError)}>
          {failure}
        </p>
      )}
    </section>
  );
}

export function NoteAudio({
  noteId,
  profileKey,
  api,
}: {
  noteId: string;
  profileKey: string | null;
  api?: NoteAudioApi;
}) {
  return <NoteAudioParts audio={useNoteAudio(noteId, profileKey, api)} />;
}
