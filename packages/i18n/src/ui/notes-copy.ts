import { useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { EmptyNoteStartLabels, NoteToolbarLabels, RecordingBlockLabels } from "@rumik/web-ui";

/** The words of a recording block: its own kinds and audio words from `notes`, the rest from `recorder`. */
export function useRecordingLabels(): RecordingBlockLabels {
  const t = useTranslations("notes");
  const r = useTranslations("recorder");
  const locale = useLocale();
  return useMemo<RecordingBlockLabels>(
    () => ({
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
      copyTranscript: t("recording.copyTranscript"),
      copied: t("recording.copied"),
      copyFailed: t("recording.copyFailed"),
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
      copyAudioPath: t("recording.copyAudioPath"),
      audioPathCopied: t("recording.audioPathCopied"),
      audioPathFailed: t("recording.audioPathFailed"),
    }),
    [t, r, locale],
  );
}

/** The words of the note toolbar. */
export function useNoteToolbarLabels(): NoteToolbarLabels {
  const t = useTranslations("notes");
  return useMemo<NoteToolbarLabels>(
    () => ({
      toolbar: t("toolbar.toolbar"),
      voice: t("toolbar.voice"),
      meeting: t("toolbar.meeting"),
      block: t("toolbar.block"),
      capture: t("toolbar.capture"),
      write: t("toolbar.write"),
      voiceRecording: t("toolbar.voiceRecording"),
      meetingRecording: t("toolbar.meetingRecording"),
      text: t("toolbar.text"),
      heading: t("toolbar.heading"),
      todo: t("toolbar.todo"),
      list: t("toolbar.list"),
      quote: t("toolbar.quote"),
      code: t("toolbar.code"),
      justType: t("toolbar.justType"),
      hint: t("toolbar.hint"),
      formalize: t("toolbar.formalize"),
    }),
    [t],
  );
}

/** The words of an empty note's ways to start. */
export function useEmptyNoteLabels(): EmptyNoteStartLabels {
  const t = useTranslations("notes");
  return useMemo<EmptyNoteStartLabels>(
    () => ({
      voiceTitle: t("emptyStart.voiceTitle"),
      voiceBody: t("emptyStart.voiceBody"),
      meetingTitle: t("emptyStart.meetingTitle"),
      meetingBody: t("emptyStart.meetingBody"),
      write: t("emptyStart.write"),
      writeHint: t("emptyStart.writeHint"),
    }),
    [t],
  );
}
