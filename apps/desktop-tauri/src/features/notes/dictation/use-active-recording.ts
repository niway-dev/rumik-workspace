import { useEffect, useState } from "react";
import { formatClock } from "@rumik/web-ui";
import type { DictationSnapshot } from "./dictation-controller";
import { useDictationSelector } from "./dictation-provider";

const isRunning = ({ phase }: DictationSnapshot) =>
  phase === "starting" || phase === "listening" || phase === "draining";

const recordingNoteIdOf = (snapshot: DictationSnapshot) =>
  isRunning(snapshot) ? snapshot.targetNoteId : null;

/** The note a recording runs into, without its clock: it changes only when the recording does. */
export const useRecordingNoteId = (): string | null => useDictationSelector(recordingNoteIdOf);

/**
 * The recording that runs now, with its clock, for the places outside the note that show it. It
 * re-renders its caller every second: call it from a leaf that shows the clock.
 */
export function useActiveRecording(): {
  noteId: string;
  meeting: boolean;
  title: string;
  clock: string;
} | null {
  const noteId = useRecordingNoteId();
  const meeting = useDictationSelector((snapshot) => snapshot.mode === "meeting");
  const title = useDictationSelector((snapshot) => snapshot.recordingTitle);
  const startedAt = useDictationSelector((snapshot) => snapshot.startedAt);
  const baseMs = useDictationSelector((snapshot) => snapshot.baseMs);
  const running = useDictationSelector(isRunning);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (noteId === null) return null;
  return {
    noteId,
    meeting,
    title: title ?? "",
    clock: formatClock(startedAt === null ? 0 : baseMs + Math.max(0, now - startedAt)),
  };
}
