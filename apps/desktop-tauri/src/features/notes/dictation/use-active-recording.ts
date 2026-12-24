import { useEffect, useState } from "react";
import type { DictationPhase } from "@/bindings";
import { formatClock } from "@rumik/web-ui";
import type { DictationSnapshot } from "./dictation-controller";
import { useDictationSelector } from "./dictation-provider";

const isRunning = ({ phase }: DictationSnapshot) =>
  phase === "starting" || phase === "listening" || phase === "paused" || phase === "draining";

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
  phase: DictationPhase;
  title: string;
  clock: string;
  /** The member closed the microphone of this meeting. */
  micMuted: boolean;
  /** Prolonged silence is warned. */
  silent: boolean;
  /** Time until the automatic stop while silent, or null with it off (or no silence). */
  stopsIn: string | null;
} | null {
  const noteId = useRecordingNoteId();
  const meeting = useDictationSelector((snapshot) => snapshot.mode === "meeting");
  const title = useDictationSelector((snapshot) => snapshot.recordingTitle);
  const phase = useDictationSelector((snapshot) => snapshot.phase);
  const elapsedMs = useDictationSelector((snapshot) => snapshot.elapsedMs);
  const resumedAt = useDictationSelector((snapshot) => snapshot.resumedAt);
  const baseMs = useDictationSelector((snapshot) => snapshot.baseMs);
  const micMuted = useDictationSelector((snapshot) => snapshot.micMuted);
  const silence = useDictationSelector((snapshot) => snapshot.silence);
  const ticking = phase === "listening";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  if (noteId === null) return null;
  // Elapsed time excludes pauses: each state event carries the accumulated offset, and only a
  // listening stretch advances from its own client anchor.
  const live = elapsedMs + (ticking && resumedAt !== null ? Math.max(0, now - resumedAt) : 0);
  return {
    noteId,
    meeting,
    phase,
    title: title ?? "",
    clock: formatClock(baseMs + live),
    micMuted,
    silent: silence !== null,
    stopsIn:
      silence === null || silence.stopAt === null
        ? null
        : formatClock(Math.ceil(Math.max(0, silence.stopAt - now) / 1000) * 1000),
  };
}
