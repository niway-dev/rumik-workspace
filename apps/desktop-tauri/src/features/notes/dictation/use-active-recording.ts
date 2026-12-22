import { useEffect, useState } from "react";
import { formatClock } from "@rumik/web-ui";
import { useDictation } from "./dictation-provider";

/** The recording that runs now, with its clock, for the places outside the note that show it. */
export function useActiveRecording(): {
  noteId: string;
  meeting: boolean;
  title: string;
  clock: string;
} | null {
  const { snapshot } = useDictation();
  const { phase, mode, targetNoteId, startedAt, baseMs, recordingTitle } = snapshot;
  const running = phase === "starting" || phase === "listening" || phase === "draining";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!running || targetNoteId === null) return null;
  return {
    noteId: targetNoteId,
    meeting: mode === "meeting",
    title: recordingTitle ?? "",
    clock: formatClock(startedAt === null ? 0 : baseMs + Math.max(0, now - startedAt)),
  };
}
