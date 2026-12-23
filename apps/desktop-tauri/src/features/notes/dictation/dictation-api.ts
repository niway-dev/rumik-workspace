import { commands, events } from "@/bindings";
import type { DictationApi } from "./dictation-controller";
import type { MeetingAvailability } from "./dictation-provider";

/** What the host (the provider and the record action) needs beyond the controller's own port. */
export type DictationHostApi = DictationApi & {
  /** Ends a running session at once, for sign-out and a server switch. */
  cancel(): Promise<unknown>;
  /** Whether the member turned dictation on; reading it never touches the microphone. */
  isEnabled(): Promise<boolean>;
  /** Meeting mode's switch and what this machine can capture; reading it never opens a device. */
  meetingAvailability(): Promise<MeetingAvailability>;
};

/** The generated dictation commands and events, behind the controller's port. */
export function createTauriDictationApi(): DictationHostApi {
  const subscribe = <T>(
    event: { listen(cb: (event: { payload: T }) => void): Promise<() => void> },
    listener: (payload: T) => void,
  ): (() => void) => {
    // Outside the Tauri runtime (a browser, a test) there is no event bus: nothing to listen to.
    try {
      const unlisten = event.listen((entry) => listener(entry.payload));
      unlisten.catch(() => {});
      return () => void unlisten.then((stop) => stop()).catch(() => {});
    } catch {
      return () => {};
    }
  };
  return {
    start: (noteId, profileKey) => commands.dictationStart(noteId, profileKey),
    startMeeting: (noteId, profileKey) => commands.meetingStart(noteId, profileKey),
    stop: () => commands.dictationStop(),
    pause: () => commands.dictationPause(),
    resume: () => commands.dictationResume(),
    setMicMuted: (muted) => commands.dictationSetMicMuted(muted),
    keepRecording: () => commands.dictationKeepRecording(),
    retarget: (noteId) => commands.dictationRetarget(noteId),
    status: () => commands.dictationStatus(),
    cancel: () => commands.dictationCancel(),
    isEnabled: async () => (await commands.dictationGetSettings()).enabled,
    meetingAvailability: async () => {
      const [settings, support] = await Promise.all([
        commands.dictationGetSettings(),
        commands.meetingSupport(),
      ]);
      return {
        enabled: settings.enabled && settings.meetingEnabled,
        supported: support.supported,
        reason: support.reason,
      };
    },
    onStateChanged: (listener) => subscribe(events.dictationStateChanged, listener),
    onSegment: (listener) => subscribe(events.sttTranscriptSegment, listener),
    onPartial: (listener) => subscribe(events.sttTranscriptPartial, listener),
    onNotice: (listener) => subscribe(events.dictationNotice, listener),
    onLevels: (listener) => subscribe(events.dictationLevels, listener),
  };
}
