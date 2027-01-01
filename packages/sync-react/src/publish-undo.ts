import { makeFunctionReference } from "convex/server";
import { newLogicalId } from "@rumik/domain/scope";
import { useEffect, useRef, useState } from "react";
import type { DocMergeClient } from "./doc-merge-deps";
import { useSyncEngine } from "./hooks";
import { serializeOfflineDrafts } from "./offline-drafts";

// See docs/features/docs-bank.md, "Undo publish".

export type PublishUndoDoc = { id: string; title: string };

export type PublishUndoMessages = {
  offline: string;
  offlineDraft: string;
  unsaved: string;
  unpublished: string;
  unavailable: string;
};

const DEFAULT_MESSAGES: PublishUndoMessages = {
  offline: "Undoing a publish needs a connection.",
  offlineDraft: "This device holds offline edits of it. Publish or discard them first.",
  unsaved: "Save or reload your edits before undoing the publish.",
  unpublished: "Publish or discard your unpublished changes first.",
  unavailable: "This publish can no longer be undone.",
};

export type UsePublishUndoInput = {
  client: DocMergeClient;
  workspaceId: string;
  doc: PublishUndoDoc | null;
  /** The live answer of `docs:getPublishUndo` for `doc`. */
  available: { until: number } | null | undefined;
  online: boolean;
  editor: { current: { flush(): Promise<unknown> } | null };
  flushDevice(): Promise<void>;
  messages?: PublishUndoMessages;
  describeError(error: unknown): string;
  onUndone(doc: PublishUndoDoc): void;
  onFailed(message: string): void;
};

export type PublishUndo = {
  /** For the document options; `undefined` once the publish cannot be undone. */
  action: { onUndo(): void; until: number; disabledReason?: string } | undefined;
  /** For the notice shown right after a publish, also once the screen has moved on. */
  undo(doc: PublishUndoDoc): void;
};

const undoPublish = makeFunctionReference<
  "mutation",
  { workspaceId: string; operationId: string; docId: string }
>("docs:undoPublish");

const reasonOf = (error: unknown) =>
  (error as { data?: { reason?: unknown } } | null)?.data?.reason;

/** A live query does not run again when time passes: the window also ends here. */
function useOpenUntil(until: number | undefined): number | undefined {
  const [ended, setEnded] = useState<number>();
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(() => setEnded(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  return until === ended ? undefined : until;
}

export function usePublishUndo(input: UsePublishUndoInput): PublishUndo {
  const { doc, online, messages = DEFAULT_MESSAGES } = input;
  const { store, engine } = useSyncEngine();
  const until = useOpenUntil(input.available?.until);
  const latest = useRef(input);
  latest.current = input;
  const busy = useRef(false);

  const refusalBefore = async (target: PublishUndoDoc): Promise<string | null> => {
    const { editor, flushDevice, messages: words = DEFAULT_MESSAGES } = latest.current;
    if (!latest.current.online) return words.offline;
    if (latest.current.doc?.id === target.id) {
      if ((await editor.current?.flush()) === "blocked") return words.unsaved;
      await flushDevice();
    }
    const draft = await serializeOfflineDrafts(store, () => store.getOfflineDraft(target.id));
    return draft === null ? null : words.offlineDraft;
  };

  const describe = (error: unknown) => {
    const { describeError, messages: words = DEFAULT_MESSAGES } = latest.current;
    const reason = reasonOf(error);
    if (reason === "UNDO_UNAVAILABLE") return words.unavailable;
    return reason === "UNPUBLISHED_DRAFT" ? words.unpublished : describeError(error);
  };

  const undo = async (target: PublishUndoDoc) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const refusal = await refusalBefore(target);
      if (refusal !== null) return latest.current.onFailed(refusal);
      const { client, workspaceId } = latest.current;
      await client.mutation(undoPublish, {
        workspaceId,
        operationId: newLogicalId(),
        docId: target.id,
      });
      latest.current.onUndone(target);
      await engine.syncOnce().catch(() => undefined);
    } catch (error) {
      latest.current.onFailed(describe(error));
    } finally {
      busy.current = false;
    }
  };

  return {
    action:
      doc === null || until === undefined
        ? undefined
        : {
            until,
            onUndo: () => void undo(doc),
            ...(online ? {} : { disabledReason: messages.offline }),
          },
    undo: (target) => void undo(target),
  };
}
