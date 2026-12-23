import type { DictationPhase } from "@/bindings";
import type { DictationSnapshot } from "../notes/dictation/dictation-controller";
import type { PanelKind, PanelSaved } from "./protocol";

/** Whether a session exists in this phase: a failed one is over, exactly like an idle one. */
export const hasSession = (phase: DictationPhase): boolean => phase !== "idle" && phase !== "error";

/** The recorded clock of the running session at `now`; `null` when none runs. */
export function recordedMs(state: DictationSnapshot, now: number): number | null {
  if (!hasSession(state.phase)) return null;
  const live =
    state.phase === "listening" && state.resumedAt !== null
      ? Math.max(0, now - state.resumedAt)
      : 0;
  return state.baseMs + state.elapsedMs + live;
}

type Running = {
  noteId: string;
  kind: PanelKind;
  recordingId: string | null;
  title: string;
  /** The recorded clock at `readAt`, and whether it was advancing then. */
  ms: number;
  readAt: number;
  advancing: boolean;
};

/**
 * Remembers the running recording so the panel can offer it once it ends ("Just saved"). It
 * follows every dictation change, not the snapshots: those are only built while the panel is
 * open, and a recording usually ends with the panel closed.
 */
export class SessionMemory {
  private running: Running | null = null;
  /** The recording that just ended; `null` while one runs or before the first. */
  saved: PanelSaved | null = null;
  /** The notes recorded into since the window opened. */
  readonly recorded = new Set<string>();

  observe(state: DictationSnapshot, now: number, title: string): void {
    const ms = recordedMs(state, now);
    if (ms === null) {
      const last = this.running;
      this.running = null;
      if (last === null) return;
      this.saved = {
        noteId: last.noteId,
        title: last.title,
        kind: last.kind,
        recordingId: last.recordingId,
        // A session that fails while listening ends without a frozen clock.
        durationMs: last.ms + (last.advancing ? Math.max(0, now - last.readAt) : 0),
      };
      return;
    }
    this.saved = null;
    if (state.phase === "starting") {
      // Nothing was recorded yet: a start that fails leaves nothing to continue.
      this.running = null;
      return;
    }
    const noteId = state.targetNoteId ?? state.noteId;
    if (noteId === null) return;
    this.recorded.add(noteId);
    this.running = {
      noteId,
      kind: state.mode === "meeting" ? "meeting" : "voice",
      recordingId: state.recordingId,
      title,
      ms,
      readAt: now,
      advancing: state.phase === "listening" && state.resumedAt !== null,
    };
  }
}
