import type { NoteRow } from "@rumik/sync-react";
import type { DictationPhase } from "@/bindings";
import type { DictationSnapshot } from "../notes/dictation/dictation-controller";
import {
  PANEL_PROTOCOL_VERSION,
  type PanelAvailability,
  type PanelLine,
  type PanelLocale,
  type PanelPhase,
  type PanelRecent,
  type PanelSaved,
  type PanelSession,
  type PanelSnapshot,
  type PanelTheme,
} from "./protocol";

/** What the Rust core reports about the running session beyond the controller's own state. */
export type SessionFacts = {
  sessionId: string;
  micDevice: string | null;
  micMuted: boolean;
  silence: { silentMs: number; stopInMs: number | null } | null;
  pauseStopInMs: number | null;
  /** Epoch ms the countdowns were read at. */
  receivedAt: number;
};

export const RECENT_LIMIT = 4;

const PHASES: Partial<Record<DictationPhase, PanelPhase>> = {
  starting: "starting",
  listening: "recording",
  paused: "paused",
  draining: "finishing",
};

export type SnapshotInput = {
  seq: number;
  profileKey: string | null;
  locale: PanelLocale;
  theme: PanelTheme;
  now: number;
  dictation: DictationSnapshot;
  facts: SessionFacts | null;
  /** The title the recording shows: its own, else its note's, else the untitled word. */
  title: string;
  lines: PanelLine[];
  voice: PanelAvailability;
  meeting: PanelAvailability;
  saved: PanelSaved | null;
  recents: PanelRecent[];
};

/** The session the panel shows, with every clock read at `now` so the panel only counts forward. */
export function buildSession(input: SnapshotInput): PanelSession | null {
  const { dictation, facts, now } = input;
  const phase = PHASES[dictation.phase];
  // Idle and error show no session: an error is reported by the main window, not here.
  if (phase === undefined) return null;
  const running = dictation.phase === "listening" && dictation.resumedAt !== null;
  const live = running ? Math.max(0, now - (dictation.resumedAt ?? now)) : 0;
  const age = facts === null ? 0 : Math.max(0, now - facts.receivedAt);
  const left = (value: number | null | undefined): number | null =>
    value === null || value === undefined ? null : Math.max(0, value - age);
  return {
    sessionId: facts?.sessionId ?? dictation.recordingId ?? "session",
    recordingId: dictation.recordingId,
    noteId: dictation.targetNoteId ?? dictation.noteId,
    title: input.title,
    mode: dictation.mode === "meeting" ? "meeting" : "voice",
    phase,
    micMuted: facts?.micMuted ?? false,
    silence:
      facts?.silence == null
        ? null
        : { silentMs: facts.silence.silentMs + age, stopInMs: left(facts.silence.stopInMs) },
    pauseStopInMs: left(facts?.pauseStopInMs),
    elapsedMs: dictation.baseMs + dictation.elapsedMs + live,
    running,
    receivedAt: now,
    micDevice: facts?.micDevice ?? null,
    lines: input.lines.slice(-2),
    partial: dictation.partial,
  };
}

export function buildSnapshot(input: SnapshotInput): PanelSnapshot {
  const session = buildSession(input);
  return {
    version: PANEL_PROTOCOL_VERSION,
    seq: input.seq,
    profileKey: input.profileKey,
    locale: input.locale,
    theme: input.theme,
    voice: input.voice,
    meeting: input.meeting,
    session,
    saved: session === null ? input.saved : null,
    recents: input.recents,
  };
}

/** A clock time today, a weekday within the last week, a short date after that. */
export function formatRecentAt(at: number, now: number, locale: string): string {
  const day = 86_400_000;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(at);
  }
  if (at >= start.getTime() - 6 * day) {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(at);
  }
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(at);
}

/** The newest live notes, with the icon each one gets. */
export function recentsOf(
  notes: readonly NoteRow[],
  recorded: ReadonlySet<string>,
  now: number,
  locale: string,
  untitled: string,
): PanelRecent[] {
  return notes
    .filter((note) => note.archivedAt === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECENT_LIMIT)
    .map((note) => ({
      noteId: note.id,
      title: note.title.trim() === "" ? untitled : note.title,
      recorded: note.mode === "meeting" || recorded.has(note.id),
      at: formatRecentAt(note.updatedAt, now, locale),
    }));
}
