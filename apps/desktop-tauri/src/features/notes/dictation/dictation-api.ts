import { commands, events } from "@/bindings";
import type { DictationApi } from "./dictation-controller";

/** What the host (the provider and the record action) needs beyond the controller's own port. */
export type DictationHostApi = DictationApi & {
  /** Ends a running session at once, for sign-out and a server switch. */
  cancel(): Promise<unknown>;
  /** Whether the member turned dictation on; reading it never touches the microphone. */
  isEnabled(): Promise<boolean>;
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
    stop: () => commands.dictationStop(),
    retarget: (noteId) => commands.dictationRetarget(noteId),
    status: () => commands.dictationStatus(),
    cancel: () => commands.dictationCancel(),
    isEnabled: async () => (await commands.dictationGetSettings()).enabled,
    onStateChanged: (listener) => subscribe(events.dictationStateChanged, listener),
    onSegment: (listener) => subscribe(events.sttTranscriptSegment, listener),
    onNotice: (listener) => subscribe(events.dictationNotice, listener),
  };
}
