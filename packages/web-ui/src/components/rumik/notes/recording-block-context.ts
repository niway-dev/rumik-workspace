// What a host gives the recording cards of a note. Without it a card still shows its transcript;
// each control appears only when the host can do what it says.
import type { RecordingKind } from "@rumik/markdown";
import { createContext } from "react";

/** The capture session that runs now. */
export type ActiveRecording = {
  recordingId: string;
  phase: "starting" | "listening" | "draining";
  kind: RecordingKind;
  /** Epoch ms this session started. */
  startedAt: number;
  /** What the recording already held before this session. */
  baseMs: number;
};

export type RecordingAudioPart = {
  audioId: string;
  url: string;
  durationMs: number | null;
  createdAt: number | null;
  /** `Me` on the left channel, `Them` on the right. */
  stereo: boolean;
  hasPeaks: boolean;
};

/** The audio this device keeps for the note. */
export type RecordingAudio = {
  parts: readonly RecordingAudioPart[];
  loadPeaks(audioId: string): Promise<number[]>;
  /** Deletes every saved part of the note on this device; the text stays. */
  deleteAll(): Promise<void>;
};

export type RecordingBlockLabels = {
  meeting: string;
  voice: string;
  titleLabel: string;
  me: string;
  them: string;
  liveMeeting: string;
  liveVoice: string;
  starting: string;
  finishing: string;
  stop: string;
  listening: string;
  noSpeech: string;
  segments(count: number): string;
  showMore(lines: number, segments: number): string;
  collapse: string;
  summarize: string;
  continueRecording: string;
  startRecording: string;
  play: string;
  pause: string;
  audioOptions: string;
  channelLabel: string;
  channelBoth: string;
  channelMe: string;
  channelThem: string;
  deleteAudio: string;
  deleteConfirm: string;
  keepAudio: string;
  deleteFailed: string;
  audioUnavailable: string;
};

export const DEFAULT_RECORDING_LABELS: RecordingBlockLabels = {
  meeting: "Meeting",
  voice: "Voice",
  titleLabel: "Recording title",
  me: "Me",
  them: "Them",
  liveMeeting: "Mic + call audio · transcribing on this device",
  liveVoice: "Mic · transcribing on this device",
  starting: "Starting the microphone",
  finishing: "Finishing the last words",
  stop: "Stop",
  listening: "Listening…",
  noSpeech: "No speech was transcribed.",
  segments: (count) => `${count} segments`,
  showMore: (lines, segments) =>
    `Show ${lines} more ${lines === 1 ? "line" : "lines"}${segments > 1 ? ` · ${segments} segments` : ""}`,
  collapse: "Collapse transcript",
  summarize: "Summarize",
  continueRecording: "Continue recording",
  startRecording: "Start recording",
  play: "Play audio",
  pause: "Pause audio",
  audioOptions: "Audio options",
  channelLabel: "Playback channels",
  channelBoth: "Both",
  channelMe: "Me",
  channelThem: "Them",
  deleteAudio: "Delete this note's audio",
  deleteConfirm: "Delete all audio saved for this note on this device? The text is kept.",
  keepAudio: "Keep audio",
  deleteFailed: "The audio could not be deleted.",
  audioUnavailable: "This audio is no longer available.",
};

export type RecordingBlockHost = {
  /** The session that writes into this note now, if any. */
  active?: ActiveRecording | null;
  /** Starts capture into a new recording, or into `recordingId` when given. Desktop only. */
  onRecord?(kind: RecordingKind, recordingId?: string): void;
  onStop?(): void;
  onSummarize?(recordingId: string): void;
  audio?: RecordingAudio | null;
  labels?: Partial<RecordingBlockLabels>;
};

export const RecordingBlockContext = createContext<{
  host: RecordingBlockHost;
  readOnly: boolean;
}>({ host: {}, readOnly: false });
