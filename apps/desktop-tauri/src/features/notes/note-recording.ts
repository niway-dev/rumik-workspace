// The recording side of a note on screen: what the editor's recording blocks and the toolbar need.
import type { useTranslations } from "@rumik/i18n";
import type { RecordingLine } from "@rumik/markdown";
import type { RecordingAudio, RecordingBlockLabels } from "@rumik/web-ui";
import { noteAudioUrl } from "./note-audio-model";
import type { NoteAudioState } from "./note-audio";

/** The stored title and length of a recording, as the editor's content holds it now. */
export function recordingIn(
  content: unknown,
  recordingId: string,
): { title: string; durationMs: number } | null {
  if (typeof content !== "object" || content === null) return null;
  const node = content as {
    type?: unknown;
    attrs?: { recordingId?: unknown; title?: unknown; durationMs?: unknown };
    content?: unknown;
  };
  if (node.type === "recordingBlock" && node.attrs?.recordingId === recordingId) {
    return {
      title: typeof node.attrs.title === "string" ? node.attrs.title : "",
      durationMs: typeof node.attrs.durationMs === "number" ? node.attrs.durationMs : 0,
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

export function recordingLabels(t: Translate): RecordingBlockLabels {
  return {
    meeting: t("recording.meeting"),
    voice: t("recording.voice"),
    titleLabel: t("recording.titleLabel"),
    me: t("recording.me"),
    them: t("recording.them"),
    liveMeeting: t("recording.liveMeeting"),
    liveVoice: t("recording.liveVoice"),
    starting: t("recording.starting"),
    finishing: t("recording.finishing"),
    stop: t("recording.stop"),
    listening: t("recording.listening"),
    pauseRecording: t("recording.pauseRecording"),
    resumeRecording: t("recording.resumeRecording"),
    pausedVoice: t("recording.pausedVoice"),
    pausedMeeting: t("recording.pausedMeeting"),
    silenceWarning: t("recording.silenceWarning"),
    noSpeech: t("recording.noSpeech"),
    segments: (count) => t("recording.segments", { count }),
    showMore: (lines, segments) =>
      segments > 1
        ? t("recording.showMoreSegments", { lines, segments })
        : t("recording.showMore", { lines }),
    collapse: t("recording.collapse"),
    summarize: t("recording.summarize"),
    continueRecording: t("recording.continueRecording"),
    startRecording: t("recording.startRecording"),
    play: t("recording.play"),
    pause: t("recording.pause"),
    audioOptions: t("recording.audioOptions"),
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
