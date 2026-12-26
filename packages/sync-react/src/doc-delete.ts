// Delete of the open document, and its Undo. Both are live mutations (never outbox items), so
// neither is offered offline, and a doc with offline edits on this device cannot be deleted.
import { makeFunctionReference } from "convex/server";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DocMergeClient } from "./doc-merge-deps";
import { useOfflineDraft } from "./offline-drafts";
import { DEFAULT_TRASH_MESSAGES, useTrashActions, type TrashDocServer } from "./trash";

export type DocDeleteDoc = {
  id: string;
  key: string;
  title: string;
  scopeKey: string;
  access: string;
};

export type UseDocDeleteInput = {
  client: DocMergeClient;
  workspaceId: string;
  doc: DocDeleteDoc | null;
  online: boolean;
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

const ACCESS_REFUSAL = "Only people with full access to this doc can delete it.";
const OFFLINE_REFUSAL = "Deleting a doc needs a connection.";

const titleOf = (doc: DocDeleteDoc) => doc.title || DEFAULT_TRASH_MESSAGES.untitled;
const itemOf = (doc: DocDeleteDoc) => ({
  kind: "doc" as const,
  id: doc.id,
  key: doc.key,
  title: doc.title,
});

export function useDocDelete(input: UseDocDeleteInput): DocDelete {
  const { client, workspaceId, doc, online } = input;
  const draft = useOfflineDraft(doc?.id ?? "");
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
    messages: DEFAULT_TRASH_MESSAGES,
  });

  const [asking, setAsking] = useState<DocDeleteDoc | null>(null);
  const busy = useRef(false);

  const restore = async (target: DocDeleteDoc) => {
    const [failure] = (await actions.restore([itemOf(target)])).failures;
    if (failure === undefined) return;
    latest.current.onUndoFailed(
      `Could not restore “${titleOf(target)}”: ${failure.reason} It is still in Trash.`,
    );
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
      // Only a team doc can be shared, and restoring does not bring the sharing back.
      if (target.scopeKey.startsWith("team:")) {
        const grants = await client.query(ref.listDocGrants, { workspaceId, docId: target.id });
        if (grants.some((grant) => grant.archivedAt === undefined)) {
          setAsking(target);
          return;
        }
      }
      await remove(target);
    });

  const refusal = (target: DocDeleteDoc) => {
    if (target.access !== "write") return ACCESS_REFUSAL;
    if (!online) return OFFLINE_REFUSAL;
    return draft == null ? undefined : DEFAULT_TRASH_MESSAGES.offlineDraft;
  };
  const disabledReason = doc === null ? undefined : refusal(doc);
  // The question belongs to the doc it was asked about: another doc on screen closes it.
  const asked = asking !== null && asking.id === doc?.id ? asking : null;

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
  };
}
