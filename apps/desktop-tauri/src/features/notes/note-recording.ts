// The recording side of a note on screen: what the editor's recording blocks and the toolbar need.
import type { useTranslations } from "@rumik/i18n";
import type { RecordingLine } from "@rumik/markdown";
import type { RecordingAudio, RecordingBlockLabels } from "@rumik/web-ui";
import { noteAudioUrl } from "./note-audio-model";
import type { NoteAudioState } from "./note-audio";

/** What the editor's content holds of a recording now. */
export type RecordingSummary = {
  title: string;
  durationMs: number;
  startedAt: number | null;
  /** Epoch ms of each later session. */
  resumedAt: number[];
  pauses: Array<{ offsetMs: number; durationMs: number }>;
};

/**
 * Epoch ms a recording last stopped capturing, when its block can tell: a recording of one session
 * ended its length plus its pauses after it started. With later sessions the block does not hold
 * how long each one ran, so it cannot be known and the answer is `null`.
 */
export function endedAtOf(recording: RecordingSummary): number | null {
  if (recording.startedAt === null || recording.resumedAt.length > 0) return null;
  const paused = recording.pauses.reduce((total, pause) => total + pause.durationMs, 0);
  return recording.startedAt + recording.durationMs + paused;
}

/** The stored title and length of a recording, as the editor's content holds it now. */
export function recordingIn(
  content: unknown,
  recordingId: string,
): RecordingSummary | null {
  if (typeof content !== "object" || content === null) return null;
  const node = content as {
    type?: unknown;
    attrs?: {
      recordingId?: unknown;
      title?: unknown;
      durationMs?: unknown;
      startedAt?: unknown;
      resumedAt?: unknown;
      pauses?: unknown;
    };
    content?: unknown;
  };
  if (node.type === "recordingBlock" && node.attrs?.recordingId === recordingId) {
    return {
      title: typeof node.attrs.title === "string" ? node.attrs.title : "",
      durationMs: typeof node.attrs.durationMs === "number" ? node.attrs.durationMs : 0,
      startedAt: typeof node.attrs.startedAt === "number" ? node.attrs.startedAt : null,
      resumedAt: Array.isArray(node.attrs.resumedAt)
        ? node.attrs.resumedAt.filter((at): at is number => typeof at === "number")
        : [],
      pauses: Array.isArray(node.attrs.pauses)
        ? (node.attrs.pauses as Array<{ durationMs?: unknown; offsetMs?: unknown }>).map(
            (pause) => ({
              offsetMs: typeof pause?.offsetMs === "number" ? pause.offsetMs : 0,
              durationMs: typeof pause?.durationMs === "number" ? pause.durationMs : 0,
            }),
          )
        : [],
    };
  }
  if (!Array.isArray(node.content)) return null;
  for (const child of node.content) {
    const found = recordingIn(child, recordingId);
    if (found !== null) return found;
  }
  return null;
}

export function recordingAudioOf(
  audio: Pick<NoteAudioState, "profileKey" | "parts" | "peaks" | "removeAll" | "retranscribe">,
): RecordingAudio | null {
  if (audio.profileKey === null) return null;
  const parts = audio.parts.map((part) => ({
    audioId: part.audioId,
    url: noteAudioUrl(part.audioId),
    durationMs: part.durationMs,
    createdAt: part.createdAt,
    stereo: part.channelMode === "stereo",
    hasPeaks: part.hasPeaks,
    // Stamped by the Rust core when the part was made, from the retention of that moment: it is
    // what its retention sweep will act on, and a later change of the setting never moves it.
    expiresAt: part.expiresAt,
  }));
  return {
    parts,
    loadPeaks: audio.peaks,
    deleteAll: audio.removeAll,
    // Each part is transcribed on its own, so the lines of a later part start after the earlier
    // ones: the block shows one recording, timed from its start.
    retranscribe: async (audioIds) => {
      const lines: RecordingLine[] = [];
      let offsetMs = 0;
      for (const audioId of audioIds) {
        const heard = await audio.retranscribe(audioId);
        for (const line of heard) {
          lines.push({
            speaker: line.speaker,
            text: line.text,
            offsetMs: offsetMs + (line.offsetMs ?? 0),
          });
        }
        offsetMs += parts.find((part) => part.audioId === audioId)?.durationMs ?? 0;
      }
      return lines;
    },
  };
}

type Translate = ReturnType<typeof useTranslations<"notes">>;
type RecorderTranslate = ReturnType<typeof useTranslations<"recorder">>;

/** The words of a recording block: its own kinds and audio words from `notes`, the rest from `recorder`. */
export function recordingLabels(
  t: Translate,
  r: RecorderTranslate,
  locale: string,
): RecordingBlockLabels {
  return {
    locale,
    meeting: t("recording.meeting"),
    voice: t("recording.voice"),
    titleLabel: t("recording.titleLabel"),
    me: r("me"),
    them: r("them"),
    recording: r("state.recording"),
    paused: r("state.paused"),
    starting: r("state.starting"),
    finishing: r("state.finishing"),
    saved: r("state.saved"),
    mic: r("source.mic"),
    call: r("source.call"),
    micOff: r("source.micOff"),
    callOff: r("source.callOff"),
    pauseRecording: r("action.pause"),
    resumeRecording: r("action.resume"),
    stop: r("action.stop"),
    mute: r("action.mute"),
    unmute: r("action.unmute"),
    continueRecording: r("action.continue"),
    more: r("action.more"),
    keepRecording: r("action.keepRecording"),
    startRecording: t("recording.startRecording"),
    tipPause: r("tip.pause"),
    tipPauseMeeting: r("tip.pauseMeeting"),
    tipResume: r("tip.resume"),
    tipStop: r("tip.stop"),
    tipMute: r("tip.mute"),
    tipUnmute: r("tip.unmute"),
    tipMicOff: r("tip.micOff"),
    openingMic: r("openingMic"),
    openingMeeting: r("openingMeeting"),
    writingLast: r("writingLast"),
    speakHint: r("speakHint"),
    listening: r("listening"),
    noSpeech: t("recording.noSpeech"),
    autoStopOff: r("autoStopOff"),
    pausedAt: (clock) => r("pausedAt", { clock }),
    stopsIn: (time) => r("stopsIn", { time }),
    pauseStopsIn: (time) => r("pauseStopsIn", { time }),
    noSpeechFor: (time) => r("noSpeechFor", { time }),
    pausedFor: (time) => r("pausedFor", { time }),
    minutes: (count) => r("minutes", { count }),
    seconds: (count) => r("seconds", { count }),
    today: r("today"),
    yesterday: r("yesterday"),
    audioUntil: (date) => r("audioUntil", { date }),
    audioKept: r("audioKept"),
    showMore: (lines) => t("recording.showMore", { lines }),
    collapse: t("recording.collapse"),
    summarize: t("recording.summarize"),
    play: t("recording.play"),
    pause: t("recording.pause"),
    channelLabel: t("recording.channelLabel"),
    channelBoth: t("recording.channelBoth"),
    channelMe: t("recording.channelMe"),
    channelThem: t("recording.channelThem"),
    deleteAudio: t("recording.deleteAudio"),
    deleteConfirm: t("recording.deleteConfirm"),
    keepAudio: t("recording.keepAudio"),
    deleteFailed: t("recording.deleteFailed"),
    audioUnavailable: t("recording.audioUnavailable"),
    regenerate: t("recording.regenerate"),
    regenerating: t("recording.regenerating"),
    regenerateFailed: t("recording.regenerateFailed"),
    seekAudio: t("recording.seekAudio"),
  };
}
