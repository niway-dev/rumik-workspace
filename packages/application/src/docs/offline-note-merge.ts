// Reconnect of a note that was written offline (Quick Notes, Layer 1). A note body follows the
// same rules as a doc body (see `offline-merge.ts`): the draft next to the replica holds the body
// the member started from (`base`) and the one they wrote (`mine`), the server's body is `theirs`,
// and nothing spoken or typed is dropped. The merge itself is the doc one; this file only adapts
// the note store, the note functions and the one extra rule a note has:
//
//   - a note created offline has no server row until its queued `notes:createNote` committed, so
//     the reconcile waits for it (outbox ordering) instead of saving into a note that is not there.
//
// The conflict keeps the doc's shape (`OfflineConflict`), with `docId` holding the note id, so the
// same resolution view serves both.
import type { ILocalStore, OfflineDocDraft, OfflineNoteDraft } from "@rumik/domain/repositories";
import {
  publishResolvedMerge,
  reconcileOfflineDraft,
  type OfflineConflict,
  type OfflineMergeDeps,
  type OfflineReconcile,
  type PublishResolved,
  type RemoteBody,
} from "./offline-merge";
import type { Block } from "@rumik/domain/docs";

/** The outbox function that creates a note: a draft waits for it to commit. */
export const CREATE_NOTE_FN = "notes:createNote";

export type OfflineNoteMergeDeps = {
  store: Pick<ILocalStore, "getOfflineNoteDraft" | "deleteOfflineNoteDraft" | "listOutbox">;
  /** The server's current body of the note (`notes:getNoteBody`). Rejects when offline. */
  loadBody(noteId: string): Promise<RemoteBody>;
  /** `notes:saveNoteBody` over revision `baseRev`; rejects with a conflict when the body moved. */
  saveBody(input: {
    noteId: string;
    baseRev: number;
    content: unknown;
    baseContent?: unknown;
  }): Promise<{ rev: number }>;
  /** True for the rejection `saveBody` raises when `baseRev` is no longer the current one. */
  isConflict(error: unknown): boolean;
};

export type OfflineNoteReconcile =
  | OfflineReconcile
  /** The note's `notes:createNote` is still in the outbox: the draft stays and waits for it. */
  | { status: "waiting" };

function asDraft(draft: OfflineNoteDraft | null): OfflineDocDraft | null {
  if (draft === null) return null;
  const { noteId, ...rest } = draft;
  return { docId: noteId, ...rest };
}

/**
 * The doc merge's dependencies, over the note draft store and the note functions. The doc merge
 * deletes a draft by id after the network save returns; a member who kept typing during that wait
 * has a newer draft by then, so the delete here removes only the draft that was read (same text and
 * timestamp) and leaves a newer one for the next reconcile. The check and the delete are two calls,
 * so a write between them can still lose: the window is one store round trip, not a network save.
 */
function docDepsOf(deps: OfflineNoteMergeDeps): OfflineMergeDeps {
  const seen = new Map<string, OfflineNoteDraft>();
  return {
    store: {
      getOfflineDraft: async (id) => {
        const draft = await deps.store.getOfflineNoteDraft(id);
        if (draft !== null) seen.set(id, draft);
        return asDraft(draft);
      },
      deleteOfflineDraft: async (id) => {
        const read = seen.get(id);
        const current = await deps.store.getOfflineNoteDraft(id);
        if (
          read !== undefined &&
          current !== null &&
          (current.updatedAt !== read.updatedAt ||
            JSON.stringify(current.draftContent) !== JSON.stringify(read.draftContent))
        ) {
          return;
        }
        await deps.store.deleteOfflineNoteDraft(id);
      },
    },
    loadBody: (id) => deps.loadBody(id),
    saveBody: ({ docId, ...rest }) => deps.saveBody({ noteId: docId, ...rest }),
    isConflict: (error) => deps.isConflict(error),
  };
}

/** True while a `notes:createNote` for `noteId` is queued (a rejected one is never going to commit). */
async function createPending(deps: OfflineNoteMergeDeps, noteId: string): Promise<boolean> {
  const queued = await deps.store.listOutbox();
  return queued.some((item) => item.fn === CREATE_NOTE_FN && item.args.noteId === noteId);
}

/**
 * Reconciles the offline draft of `noteId` with the server's body: a fast-forward when the head
 * is still the draft's base, a three-way block merge when it moved (saved when clean, returned as
 * a conflict when blocks overlap). It never deletes a draft that was not published or confirmed
 * empty, and never throws for a body it could not reach: the draft stays for the next trigger.
 */
export async function reconcileOfflineNoteDraft(
  deps: OfflineNoteMergeDeps,
  noteId: string,
): Promise<OfflineNoteReconcile> {
  if ((await deps.store.getOfflineNoteDraft(noteId)) === null) return { status: "none" };
  if (await createPending(deps, noteId)) return { status: "waiting" };
  return reconcileOfflineDraft(docDepsOf(deps), noteId);
}

/** Saves the member's resolution of a note conflict, like `publishResolvedMerge` for a doc. */
export function publishResolvedNoteMerge(
  deps: OfflineNoteMergeDeps,
  conflict: OfflineConflict,
  resolutions: Readonly<Record<number, Block[]>>,
): Promise<PublishResolved> {
  return publishResolvedMerge(docDepsOf(deps), conflict, resolutions);
}
