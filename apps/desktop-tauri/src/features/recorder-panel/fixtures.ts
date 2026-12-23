import { PANEL_PROTOCOL_VERSION, type PanelSession, type PanelSnapshot } from "./protocol";

/** The instant every fixture is read at, so clocks never move. */
export const FIXTURE_NOW = 1_800_000_000_000;

const session = (patch: Partial<PanelSession>): PanelSession => ({
  sessionId: "s1",
  recordingId: "r1",
  noteId: "n1",
  title: "Weekly sync with design",
  mode: "meeting",
  phase: "recording",
  micMuted: false,
  silence: null,
  pauseStopInMs: null,
  elapsedMs: 86_000,
  running: false,
  receivedAt: FIXTURE_NOW,
  micDevice: "MacBook Pro Microphone",
  lines: [
    { speaker: "them", text: "Can we ship the panel on Friday?", atMs: 70_000 },
    { speaker: "me", text: "Yes, once the board is matched.", atMs: 80_000 },
  ],
  partial: { speaker: "them", text: "Great, then I will" },
  ...patch,
});

const base: PanelSnapshot = {
  version: PANEL_PROTOCOL_VERSION,
  source: "main-1",
  seq: 1,
  profileKey: "profile-1",
  locale: "en",
  theme: "dark",
  voice: { enabled: true, reason: null },
  meeting: { enabled: true, reason: null },
  session: null,
  saved: null,
  recents: [
    { noteId: "n2", title: "Standup notes", recorded: true, at: "09:12" },
    { noteId: "n3", title: "Reading list", recorded: false, at: "Tue" },
    { noteId: "n4", title: "Untitled note", recorded: false, at: "Dec 12" },
  ],
};

export type FixtureName =
  | "idle"
  | "idle-saved"
  | "idle-voice-off"
  | "idle-meeting-unavailable"
  | "recording"
  | "recording-voice"
  | "muted"
  | "paused"
  | "no-speech"
  | "starting"
  | "finishing";

export const FIXTURES: Record<FixtureName, PanelSnapshot> = {
  idle: base,
  "idle-saved": {
    ...base,
    saved: {
      noteId: "n1",
      title: "Weekly sync with design",
      kind: "meeting",
      recordingId: "r1",
      durationMs: 1_800_000,
    },
  },
  "idle-voice-off": {
    ...base,
    voice: { enabled: false, reason: "Dictation is off. Turn it on in Settings." },
    meeting: { enabled: false, reason: "Dictation is off. Turn it on in Settings." },
  },
  "idle-meeting-unavailable": {
    ...base,
    meeting: { enabled: false, reason: "This computer cannot capture system audio." },
  },
  recording: { ...base, session: session({}) },
  "recording-voice": {
    ...base,
    session: session({ mode: "voice", lines: [], partial: { speaker: "me", text: "Remember to" } }),
  },
  muted: { ...base, session: session({ micMuted: true }) },
  paused: { ...base, session: session({ phase: "paused", partial: null, pauseStopInMs: 600_000 }) },
  "no-speech": {
    ...base,
    session: session({ silence: { silentMs: 300_000, stopInMs: 272_000 }, partial: null }),
  },
  starting: {
    ...base,
    session: session({ phase: "starting", lines: [], partial: null, elapsedMs: 0 }),
  },
  finishing: { ...base, session: session({ phase: "finishing", partial: null }) },
};
