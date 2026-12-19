import { commands, events } from "@/bindings";
import type { DictationApi } from "./dictation-controller";

/** The generated dictation commands and events, behind the controller's port. */
export function createTauriDictationApi(): DictationApi {
  const subscribe = <T>(
    event: { listen(cb: (event: { payload: T }) => void): Promise<() => void> },
    listener: (payload: T) => void,
  ): (() => void) => {
    const unlisten = event.listen((entry) => listener(entry.payload));
    return () => void unlisten.then((stop) => stop());
  };
  return {
    start: (noteId, profileKey) => commands.dictationStart(noteId, profileKey),
    stop: () => commands.dictationStop(),
    retarget: (noteId) => commands.dictationRetarget(noteId),
    status: () => commands.dictationStatus(),
    onStateChanged: (listener) => subscribe(events.dictationStateChanged, listener),
    onSegment: (listener) => subscribe(events.sttTranscriptSegment, listener),
    onNotice: (listener) => subscribe(events.dictationNotice, listener),
  };
}
