import type { DictationPhase } from "@/bindings";

/**
 * The `record-note` command: a normal create, then the note opens, then (only when asked) dictation
 * starts into it. Creation never depends on the microphone: a failed start leaves an empty note.
 */
export async function createNoteAndDictate(steps: {
  createNote(): Promise<string>;
  open(noteId: string): void;
  dictate?(noteId: string): Promise<void>;
}): Promise<string> {
  const noteId = await steps.createNote();
  steps.open(noteId);
  await steps.dictate?.(noteId);
  return noteId;
}

/**
 * The record-note command and canvas record action: while a session is paused the press resumes
 * that same session and never creates a note; otherwise it asks the screen to record a new one.
 */
export function recordNoteCommand(steps: {
  phase: DictationPhase;
  resume(): Promise<void> | void;
  recordNewNote(): void;
}): void {
  if (steps.phase === "paused") {
    void steps.resume();
    return;
  }
  steps.recordNewNote();
}
