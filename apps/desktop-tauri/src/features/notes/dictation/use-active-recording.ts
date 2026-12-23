import { useEffect, useState } from "react";
import type { DictationPhase } from "@/bindings";
import { formatClock } from "@rumik/web-ui";
import { useDictation } from "./dictation-provider";

/** The recording that runs now, with its clock, for the places outside the note that show it. */
export function useActiveRecording(): {
  noteId: string;
  meeting: boolean;
  phase: DictationPhase;
  title: string;
  clock: string;
} | null {
  const { snapshot } = useDictation();
  const { phase, mode, targetNoteId, baseMs, recordingTitle, elapsedMs, resumedAt } = snapshot;
  const running =
    phase === "starting" || phase === "listening" || phase === "paused" || phase === "draining";
  const ticking = phase === "listening";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!running || targetNoteId === null) return null;
  // Elapsed time excludes pauses: each state event carries the accumulated offset, and only a
  // listening stretch advances from its own client anchor.
  const live = elapsedMs + (ticking && resumedAt !== null ? Math.max(0, now - resumedAt) : 0);
  return {
    noteId: targetNoteId,
    meeting: mode === "meeting",
    phase,
    title: recordingTitle ?? "",
    clock: formatClock(baseMs + live),
  };
}
