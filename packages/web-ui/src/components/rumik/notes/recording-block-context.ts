// What a host gives the recording cards of a note. Without it a card still shows its transcript;
// each control appears only when the host can do what it says.
import type { RecordingKind, RecordingLine } from "@rumik/markdown";
import { createContext } from "react";

/** How loud each source is, 0 to 1; `null` while that source is closed. */
export type RecordingLevels = { me: number | null; them: number | null };

/**
 * The live levels as a store of their own: they change several times per second, and only the bars
 * that draw them subscribe, so the transcript never re-renders for them.
 */
export type RecordingLevelStore = {
  getSnapshot(): RecordingLevels;
  subscribe(listener: () => void): () => void;
};

/** The capture session that runs now. */
export type ActiveRecording = {
  recordingId: string;
  phase: "starting" | "listening" | "paused" | "draining";
  kind: RecordingKind;
  /** Epoch ms this session started. */
  startedAt: number;
  /** What the recording already held before this session. */
  baseMs: number;
  /** Active recording time before the current listening stretch, excluding pauses. */
  elapsedMs?: number;
  /** Epoch ms the current listening stretch began, or null while starting, paused or draining. */
  resumedAt?: number | null;
  /** Set while prolonged silence is warned; epoch ms, `stopAt` null with the automatic stop off. */
  silence?: { since: number; stopAt: number | null } | null;
  /** Epoch ms a paused session stops and saves, or null when it never does. */
  pauseStopAt?: number | null;
  /** The microphone of a meeting is closed by the member; the call audio keeps recording. */
  micMuted?: boolean;
  /** The microphone in use, by its system name. */
  micDevice?: string | null;
  levels?: RecordingLevelStore;
  /**
   * The words being heard right now, before they are committed as a line. `atMs` is when the
   * phrase started, in recording time; without it the line is stamped with the clock.
   */
  partial?: { speaker: string; text: string; atMs?: number | null } | null;
};

export type RecordingAudioPart = {
  audioId: string;
  url: string;
  durationMs: number | null;
  createdAt: number | null;
  /** `Me` on the left channel, `Them` on the right. */
  stereo: boolean;
  hasPeaks: boolean;
  /** Epoch ms this device deletes the part by itself; null or absent when it is kept. */
  expiresAt?: number | null;
};

/** The audio this device keeps for the note. */
export type RecordingAudio = {
  parts: readonly RecordingAudioPart[];
  loadPeaks(audioId: string): Promise<number[]>;
  /** Deletes every saved part of the note on this device; the text stays. */
  deleteAll(): Promise<void>;
  /**
   * Transcribes the given parts again on this device and answers the lines of the whole recording,
   * timed from its start. Without it a card offers no way to regenerate its transcript.
   */
  retranscribe?(audioIds: readonly string[]): Promise<RecordingLine[]>;
  /** Copies where the given parts are stored on this computer, one path per line. */
  copyPaths?(audioIds: readonly string[]): Promise<void>;
};

export type RecordingBlockLabels = {
  /** BCP 47 tag of the language of the labels; dates and times are written in it. */
  locale: string;
  meeting: string;
  voice: string;
  titleLabel: string;
  me: string;
  them: string;
  /** State words of the card. */
  recording: string;
  paused: string;
  starting: string;
  finishing: string;
  saved: string;
  /** Sources. */
  mic: string;
  call: string;
  micOff: string;
  callOff: string;
  /** Buttons. */
  pauseRecording: string;
  resumeRecording: string;
  stop: string;
  mute: string;
  unmute: string;
  continueRecording: string;
  more: string;
  keepRecording: string;
  startRecording: string;
  /** What a hover or a focus on a button says. */
  tipPause: string;
  tipPauseMeeting: string;
  tipResume: string;
  tipStop: string;
  tipMute: string;
  tipUnmute: string;
  tipMicOff: string;
  /** Lines of the status row and the body. */
  openingMic: string;
  openingMeeting: string;
  writingLast: string;
  speakHint: string;
  listening: string;
  noSpeech: string;
  autoStopOff: string;
  pausedAt(clock: string): string;
  stopsIn(time: string): string;
  pauseStopsIn(time: string): string;
  noSpeechFor(time: string): string;
  pausedFor(time: string): string;
  minutes(count: number): string;
  seconds(count: number): string;
  today: string;
  yesterday: string;
  audioUntil(date: string): string;
  audioKept: string;
  /** Transcript. */
  showMore(lines: number): string;
  collapse: string;
  copyTranscript: string;
  copied: string;
  copyFailed: string;
  summarize: string;
  /** Saved audio. */
  play: string;
  pause: string;
  channelLabel: string;
  channelBoth: string;
  channelMe: string;
  channelThem: string;
  deleteAudio: string;
  deleteConfirm: string;
  keepAudio: string;
  deleteFailed: string;
  audioUnavailable: string;
  regenerate: string;
  regenerating: string;
  regenerateFailed: string;
  seekAudio: string;
  copyAudioPath: string;
  audioPathCopied: string;
  audioPathFailed: string;
};

export const DEFAULT_RECORDING_LABELS: RecordingBlockLabels = {
  locale: "en",
  meeting: "Meeting",
  voice: "Voice",
  titleLabel: "Recording title",
  me: "Me",
  them: "Them",
  recording: "Recording",
  paused: "Paused",
  starting: "Starting",
  finishing: "Finishing",
  saved: "Saved",
  mic: "Mic",
  call: "Call audio",
  micOff: "Microphone off",
  callOff: "Call audio off",
  pauseRecording: "Pause",
  resumeRecording: "Resume",
  stop: "Stop",
  mute: "Mute",
  unmute: "Unmute",
  continueRecording: "Continue",
  more: "More",
  keepRecording: "Keep recording",
  startRecording: "Start recording",
  tipPause: "Pause and turn the microphone off",
  tipPauseMeeting: "Pause and turn microphone and call audio off",
  tipResume: "Resume in this block",
  tipStop: "Stop and save",
  tipMute: "Mute in this recording. The call still hears you",
  tipUnmute: "Record my microphone again",
  tipMicOff: "The microphone is already off",
  openingMic: "Opening the microphone",
  openingMeeting: "Opening microphone and call audio",
  writingLast: "Microphone off. Writing the last phrases",
  speakHint: "Speak when it says Recording.",
  listening: "Listening…",
  noSpeech: "No speech was transcribed.",
  autoStopOff: "Auto-stop is off, so it keeps recording.",
  pausedAt: (clock) => `Paused at ${clock}. Nothing is being recorded.`,
  stopsIn: (time) => `Stops and saves in ${time}.`,
  pauseStopsIn: (time) => `Stops and saves in ${time}`,
  noSpeechFor: (time) => `No speech for ${time}.`,
  pausedFor: (time) => `Paused for ${time}`,
  minutes: (count) => `${count} min`,
  seconds: (count) => `${count} s`,
  today: "Today",
  yesterday: "Yesterday",
  audioUntil: (date) => `Audio on this device until ${date}`,
  audioKept: "Audio on this device",
  showMore: (lines) => `Show ${lines} more ${lines === 1 ? "line" : "lines"}`,
  collapse: "Collapse transcript",
  copyTranscript: "Copy transcript",
  copied: "Copied",
  copyFailed: "The transcript could not be copied.",
  summarize: "Summarize",
  play: "Play audio",
  pause: "Pause audio",
  channelLabel: "Playback channels",
  channelBoth: "Both",
  channelMe: "Me",
  channelThem: "Them",
  deleteAudio: "Delete this note's audio",
  deleteConfirm: "Delete all audio saved for this note on this device? The text is kept.",
  keepAudio: "Keep audio",
  deleteFailed: "The audio could not be deleted.",
  audioUnavailable: "This audio is no longer available.",
  regenerate: "Regenerate transcript",
  regenerating: "Regenerating transcript…",
  regenerateFailed: "The transcript could not be regenerated.",
  seekAudio: "Seek in the audio",
  copyAudioPath: "Copy audio path",
  audioPathCopied: "Audio path copied",
  audioPathFailed: "The audio path could not be copied.",
};

export type RecordingBlockHost = {
  /** The session that writes into this note now, if any. */
  active?: ActiveRecording | null;
  /** Starts capture into a new recording, or into `recordingId` when given. Desktop only. */
  onRecord?(kind: RecordingKind, recordingId?: string): void;
  onStop?(): void;
  onPause?(): void;
  onResume?(): void;
  /** Closes or reopens the member's microphone in a meeting. */
  onMuteMic?(muted: boolean): void;
  /** Dismisses the silence warning and restarts its countdown. */
  onKeepRecording?(): void;
  onSummarize?(recordingId: string): void;
  audio?: RecordingAudio | null;
  labels?: Partial<RecordingBlockLabels>;
};

export const RecordingBlockContext = createContext<{
  host: RecordingBlockHost;
  readOnly: boolean;
}>({ host: {}, readOnly: false });
