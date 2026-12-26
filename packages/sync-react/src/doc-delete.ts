// Delete of a document (the open one or one picked in a list), and its Undo. Both are live mutations (never outbox items), so
// neither is offered offline, and a doc with offline edits on this device cannot be deleted.
import { makeFunctionReference } from "convex/server";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DocMergeClient } from "./doc-merge-deps";
import { useOfflineDrafts } from "./offline-drafts";
import {
  DEFAULT_TRASH_MESSAGES,
  useTrashActions,
  type TrashDocServer,
  type TrashMessages,
} from "./trash";

export type DocDeleteDoc = {
  id: string;
  key: string;
  title: string;
  scopeKey: string;
  access: string;
};

/** Every word this hook says, on top of the refusals of the Trash itself. */
export type DocDeleteMessages = TrashMessages & {
  /** The member can read the doc but not delete it. */
  noAccess: string;
  deleteOffline: string;
  undoFailed(title: string, reason: string): string;
};

const DEFAULT_MESSAGES: DocDeleteMessages = {
  ...DEFAULT_TRASH_MESSAGES,
  noAccess: "Only people with full access to this doc can delete it.",
  deleteOffline: "Deleting a doc needs a connection.",
  undoFailed: (title, reason) => `Could not restore “${title}”: ${reason} It is still in Trash.`,
};

export type UseDocDeleteInput = {
  client: DocMergeClient;
  workspaceId: string;
  doc: DocDeleteDoc | null;
  online: boolean;
  /** In the member's language; English without them. Keep it stable between renders. */
  messages?: DocDeleteMessages;
  /** The words of a refused server call. */
  describeError(error: unknown): string;
  /** The doc is in the Trash. `undo` brings it back, also after the screen has moved on. */
  onDeleted(deleted: { docId: string; title: string; undo(): void }): void;
  onFailed(message: string): void;
  onUndoFailed(message: string): void;
};

export type DocDelete = {
  /** For the document options; `undefined` while no doc is open. */
  action: { onDelete(): void; disabledReason?: string } | undefined;
  /** The question asked before deleting a doc that other teams can read. */
  confirm: { open: boolean; title: string; onConfirm(): void; onClose(): void };
  /** The same Delete for a doc picked in a list; a refusal reaches `onFailed`. */
  deleteDoc(target: DocDeleteDoc): void;
  /** Why this device cannot delete a doc (it has offline edits), or null. */
  draftBlockOf(docId: string): string | null;
};

type DocArgs = { workspaceId: string; operationId: string; docId: string };

const ref = {
  deleteDoc: makeFunctionReference<"mutation", DocArgs>("docs:deleteDoc"),
  restoreDoc: makeFunctionReference<"mutation", DocArgs>("docs:restoreDoc"),
  listDocGrants: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string },
    { archivedAt?: number }[]
  >("docGrants:listDocGrants"),
};

const itemOf = (doc: DocDeleteDoc) => ({
  kind: "doc" as const,
  id: doc.id,
  key: doc.key,
  title: doc.title,
});

export function useDocDelete(input: UseDocDeleteInput): DocDelete {
  const { client, workspaceId, doc, online, messages = DEFAULT_MESSAGES } = input;
  const titleOf = (target: DocDeleteDoc) => target.title || messages.untitled;
  const drafts = useOfflineDrafts();
  const hasDraft = (docId: string) => drafts?.some((draft) => draft.docId === docId) ?? false;
  // Read at call time: an Undo outlives the render that offered it.
  const latest = useRef(input);
  latest.current = input;

  const docs = useMemo<TrashDocServer>(
    () => ({
      deleteDoc: (args) => client.mutation(ref.deleteDoc, args),
      restoreDoc: (args) => client.mutation(ref.restoreDoc, args),
    }),
    [client],
  );
  const isOnline = useCallback(() => latest.current.online, []);
  const describeError = useCallback((error: unknown) => latest.current.describeError(error), []);
  const actions = useTrashActions({
    workspaceId,
    docs,
    isOnline,
    describeError,
    messages,
  });

  const [asking, setAsking] = useState<{ doc: DocDeleteDoc; openId: string | null } | null>(null);
  const busy = useRef(false);

  const restore = async (target: DocDeleteDoc) => {
    const [failure] = (await actions.restore([itemOf(target)])).failures;
    if (failure === undefined) return;
    const words = latest.current.messages ?? DEFAULT_MESSAGES;
    latest.current.onUndoFailed(words.undoFailed(titleOf(target), failure.reason));
  };

  const remove = async (target: DocDeleteDoc) => {
    const [failure] = (await actions.delete([itemOf(target)])).failures;
    if (failure !== undefined) {
      latest.current.onFailed(failure.reason);
      return;
    }
    latest.current.onDeleted({
      docId: target.id,
      title: titleOf(target),
      undo: () => void restore(target),
    });
  };

  /** One delete at a time: a second click while the first is out does nothing. */
  const once = async (run: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await run();
    } catch (error) {
      latest.current.onFailed(latest.current.describeError(error));
    } finally {
      busy.current = false;
    }
  };

  const onDelete = (target: DocDeleteDoc) =>
    once(async () => {
      const openId = latest.current.doc?.id ?? null;
      // Only a team doc can be shared, and restoring does not bring the sharing back.
      if (target.scopeKey.startsWith("team:")) {
        const grants = await client.query(ref.listDocGrants, { workspaceId, docId: target.id });
        if (grants.some((grant) => grant.archivedAt === undefined)) {
          setAsking({ doc: target, openId });
          return;
        }
      }
      await remove(target);
    });

  const refusal = (target: DocDeleteDoc) => {
    if (target.access !== "write") return messages.noAccess;
    if (!online) return messages.deleteOffline;
    return hasDraft(target.id) ? messages.offlineDraft : undefined;
  };
  const disabledReason = doc === null ? undefined : refusal(doc);
  // The question belongs to the screen it was asked on: another doc on screen closes it.
  const asked = asking !== null && asking.openId === (doc?.id ?? null) ? asking.doc : null;

  return {
    action:
      doc === null
        ? undefined
        : {
            onDelete: () => void onDelete(doc),
            ...(disabledReason === undefined ? {} : { disabledReason }),
          },
    confirm: {
      open: asked !== null,
      title: asked === null ? "" : titleOf(asked),
      onConfirm: () => {
        setAsking(null);
        if (asked !== null) void once(() => remove(asked));
      },
      onClose: () => setAsking(null),
    },
    deleteDoc: (target) => {
      const refused = refusal(target);
      if (refused === undefined) void onDelete(target);
      else latest.current.onFailed(refused);
    },
    draftBlockOf: (docId) => (hasDraft(docId) ? messages.offlineDraft : null),
  };
}
