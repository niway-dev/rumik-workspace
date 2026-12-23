import { useMemo } from "react";
import type { RecordingBlockHost } from "@rumik/web-ui";
import type { DictationSnapshot } from "./dictation-controller";
import { useDictationSelector } from "./dictation-provider";

/** One field of the live state while it records into `noteId`, else `null`. */
function useTargetField<T>(noteId: string, read: (snapshot: DictationSnapshot) => T): T | null {
  return useDictationSelector((snapshot) =>
    snapshot.targetNoteId === noteId ? read(snapshot) : null,
  );
}

/**
 * The recording running into `noteId`, as its recording block draws it; `null` while none does.
 * Each field is read on its own, so a session in another note never re-renders the caller.
 */
export function useLiveRecording(noteId: string): NonNullable<RecordingBlockHost["active"]> | null {
  const recordingId = useTargetField(noteId, (snapshot) => snapshot.recordingId);
  const phase = useTargetField(noteId, (snapshot) => snapshot.phase);
  const mode = useTargetField(noteId, (snapshot) => snapshot.mode);
  const startedAt = useTargetField(noteId, (snapshot) => snapshot.startedAt);
  const baseMs = useTargetField(noteId, (snapshot) => snapshot.baseMs);
  const partial = useTargetField(noteId, (snapshot) => snapshot.partial);
  return useMemo(() => {
    if (recordingId === null || startedAt === null) return null;
    if (phase !== "starting" && phase !== "listening" && phase !== "draining") return null;
    return {
      recordingId,
      phase,
      kind: mode === "meeting" ? ("meeting" as const) : ("voice" as const),
      startedAt,
      baseMs: baseMs ?? 0,
      partial,
    };
  }, [recordingId, phase, mode, startedAt, baseMs, partial]);
}
