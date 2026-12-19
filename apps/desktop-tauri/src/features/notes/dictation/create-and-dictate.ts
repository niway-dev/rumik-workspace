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
