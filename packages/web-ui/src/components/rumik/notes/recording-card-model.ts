// What the recording card reads from its state: clocks, countdowns, dates and the order of lines.
// No React except the clock hook, and no I/O.
import type { RecordingLine, RecordingPause } from "@rumik/markdown";
import { useEffect, useState } from "react";
import type { ActiveRecording, RecordingBlockLabels } from "./recording-block-context";
import { formatClock } from "./recording-model";

export type CardPhase = "ready" | "starting" | "recording" | "paused" | "finishing" | "finished";

export function cardPhase(active: ActiveRecording | null, ready: boolean): CardPhase {
  if (active === null) return ready ? "ready" : "finished";
  if (active.phase === "listening") return "recording";
  if (active.phase === "draining") return "finishing";
  return active.phase;
}

/** The time now, ticking every second while `running`. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/**
 * Recorded time of a live card: what the recording already held, plus the active time of this
 * session. Only a listening session adds the stretch that is running; a paused, starting or
 * finishing one shows the frozen offset. A host that sends no offset keeps the wall clock.
 */
export function liveElapsedMs(active: ActiveRecording, now: number): number {
  const listening = active.phase === "listening";
  if (active.elapsedMs === undefined) {
    return active.baseMs + (listening ? Math.max(0, now - active.startedAt) : 0);
  }
  const stretch = listening && active.resumedAt != null ? Math.max(0, now - active.resumedAt) : 0;
  return active.baseMs + active.elapsedMs + stretch;
}

/** `04:32` left until `stopAt`, rounded up so the last second still reads `00:01`. */
export function countdown(stopAt: number, now: number): string {
  return formatClock(Math.ceil(Math.max(0, stopAt - now) / 1000) * 1000);
}

/** A span of time in words: seconds under a minute, else whole minutes (`round` or `ceil`). */
export function spanText(
  ms: number,
  labels: RecordingBlockLabels,
  rounding: "round" | "ceil" | "floor" = "round",
): string {
  if (ms < 60_000) return labels.seconds(Math.max(1, Math.round(ms / 1000)));
  return labels.minutes(Math[rounding](ms / 60_000));
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** `Jan 22` or `22 ene`: how the language of the labels writes a day without its year. */
export function shortDate(epoch: number, locale: string): string {
  return new Date(epoch).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** `Today 14:42`, `Yesterday 14:42`, or `Jan 22 14:42`, in the language of the labels. */
export function dayStamp(epoch: number, now: number, labels: RecordingBlockLabels): string {
  const at = new Date(epoch);
  const time = at.toLocaleTimeString(labels.locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  const day = sameDay(at, today)
    ? labels.today
    : sameDay(at, yesterday)
      ? labels.yesterday
      : shortDate(epoch, labels.locale);
  return `${day} ${time}`;
}

/** An entry of the transcript: a spoken line or the mark of a pause before the next one. */
export type TranscriptRow =
  | { kind: "line"; line: RecordingLine; index: number }
  | { kind: "pause"; pause: RecordingPause };

/**
 * The lines in order with each pause placed before the first line spoken after it. A pause with
 * nothing spoken after it yet marks nothing, so it is not shown.
 */
export function transcriptRows(
  lines: readonly RecordingLine[],
  pauses: readonly RecordingPause[],
): TranscriptRow[] {
  const ordered = [...pauses].sort((a, b) => a.offsetMs - b.offsetMs);
  const rows: TranscriptRow[] = [];
  let next = 0;
  lines.forEach((line, index) => {
    while (next < ordered.length && ordered[next]!.offsetMs < line.offsetMs) {
      rows.push({ kind: "pause", pause: ordered[next]! });
      next += 1;
    }
    rows.push({ kind: "line", line, index });
  });
  return rows;
}

/** The line being heard at `elapsedMs`: the last one that started, or none before the first. */
export function currentLineIndex(lines: readonly RecordingLine[], elapsedMs: number): number {
  let found = -1;
  lines.forEach((line, index) => {
    if (line.offsetMs <= elapsedMs && (found < 0 || line.offsetMs >= lines[found]!.offsetMs)) {
      found = index;
    }
  });
  return found;
}
