import type { ILocalStore } from "@rumik/domain/repositories";

/**
 * Keeps the server-confirmed body of a note in the replica (`bodies`, purged with its scope), so a
 * device that saved or merged it can reopen the note offline at the revision it just wrote. A note
 * the replica has no row for is skipped: its scope is unknown.
 */
export async function cacheNoteBody(
  store: Pick<ILocalStore, "getRow" | "applyBatch">,
  reader: { touch(tables: string[]): void },
  note: { noteId: string; rev: number; headRev?: number; content: unknown },
): Promise<void> {
  const row = await store.getRow("notes", note.noteId);
  if (row === null) return;
  await store.applyBatch({
    upserts: [
      {
        table: "bodies",
        id: note.noteId,
        scopeKey: row.scopeKey,
        rev: note.rev,
        data: {
          rootId: note.noteId,
          rev: note.rev,
          headRev: note.headRev ?? 0,
          schemaVersion: 1,
          content: note.content,
        },
      },
    ],
    deletes: [],
  });
  reader.touch(["bodies"]);
}
