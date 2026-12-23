import { vi } from "vitest";
import type {
  DictationLevels,
  DictationNotice,
  DictationPhase,
  DictationStateChanged,
  SttTranscriptPartial,
  SttTranscriptSegment,
} from "@/bindings";
import type { DictationHostApi } from "./dictation-api";

/** A dictation API with no microphone: every call is a spy and the events are fired by the test. */
export function fakeDictationApi(
  options: {
    enabled?: boolean;
    meeting?: { enabled: boolean; supported: boolean; reason: string | null };
  } = {},
) {
  const states = new Set<(state: DictationStateChanged) => void>();
  const segments = new Set<(segment: SttTranscriptSegment) => void>();
  const partials = new Set<(partial: SttTranscriptPartial) => void>();
  const notices = new Set<(notice: DictationNotice) => void>();
  const levels = new Set<(levels: DictationLevels) => void>();
  const idle = (): DictationStateChanged => ({
    phase: "idle",
    mode: "dictation",
    sessionId: "",
    noteId: null,
    device: null,
    savingAudio: false,
    error: null,
    elapsedMs: 0,
    micMuted: false,
    silence: null,
    pauseStopInMs: null,
  });
  const api = {
    start: vi.fn(async (_noteId: string, _profileKey: string): Promise<unknown> => null),
    startMeeting: vi.fn(async (_noteId: string, _profileKey: string): Promise<unknown> => null),
    meetingAvailability: vi.fn(
      async () => options.meeting ?? { enabled: false, supported: true, reason: null },
    ),
    stop: vi.fn(async (): Promise<unknown> => null),
    pause: vi.fn(async (): Promise<unknown> => null),
    resume: vi.fn(async (): Promise<unknown> => null),
    setMicMuted: vi.fn(async (_muted: boolean): Promise<unknown> => null),
    keepRecording: vi.fn(async (): Promise<unknown> => null),
    retarget: vi.fn(async (_noteId: string): Promise<unknown> => null),
    status: vi.fn(async () => idle()),
    cancel: vi.fn(async (): Promise<unknown> => null),
    isEnabled: vi.fn(async () => options.enabled ?? false),
    onStateChanged: (listener: (state: DictationStateChanged) => void) => {
      states.add(listener);
      return () => states.delete(listener);
    },
    onSegment: (listener: (segment: SttTranscriptSegment) => void) => {
      segments.add(listener);
      return () => segments.delete(listener);
    },
    onPartial: (listener: (partial: SttTranscriptPartial) => void) => {
      partials.add(listener);
      return () => partials.delete(listener);
    },
    onNotice: (listener: (notice: DictationNotice) => void) => {
      notices.add(listener);
      return () => notices.delete(listener);
    },
    onLevels: (listener: (levels: DictationLevels) => void) => {
      levels.add(listener);
      return () => levels.delete(listener);
    },
  } satisfies DictationHostApi;
  return {
    api,
    emitState(phase: DictationPhase, extra: Partial<DictationStateChanged> = {}) {
      const state: DictationStateChanged = {
        ...idle(),
        phase,
        ...(phase === "idle" ? {} : { sessionId: "s1", noteId: "n1" }),
        ...extra,
      };
      for (const listener of states) listener(state);
    },
    emitSegment(
      text: string,
      noteId = "n1",
      speaker: SttTranscriptSegment["speaker"] = null,
      startMs: number | null = null,
    ) {
      for (const listener of segments)
        listener({ sessionId: "s1", noteId, seq: 0, text, speaker, startMs });
    },
    emitPartial(
      text: string,
      noteId = "n1",
      speaker: SttTranscriptPartial["speaker"] = null,
      startMs: number | null = null,
    ) {
      for (const listener of partials)
        listener({ sessionId: "s1", noteId, text, speaker, startMs });
    },
    emitNotice(kind: string, message: string) {
      for (const listener of notices) listener({ sessionId: "s1", kind, message });
    },
    emitLevels(me: number | null, them: number | null = null, sessionId = "s1") {
      for (const listener of levels) listener({ sessionId, me, them });
    },
    listenerCount: () => states.size + segments.size + partials.size + notices.size + levels.size,
  };
}
