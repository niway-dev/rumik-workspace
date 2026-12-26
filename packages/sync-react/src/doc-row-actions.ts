// What the doc and folder rows of the explorer and the Knowledge bank write. Live mutations, never
// outbox items: none is offered offline. See docs/features/docs-bank.md.
import { makeFunctionReference } from "convex/server";
import { useMemo, useRef } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import type { DocDelete } from "./doc-delete";
import type { DocMergeClient } from "./doc-merge-deps";
import { replicaDocView } from "./docs-screen-helpers";
import type { DocsExplorer } from "./docs";
import { useReplicaRows, useSyncEngine } from "./hooks";

export type DocRowMessages = {
  offline: string;
  adminOnly: string;
};

const DEFAULT_MESSAGES: DocRowMessages = {
  offline: "Changing docs needs a connection.",
  adminOnly: "Only an admin can change workspace folders.",
};

export type UseDocRowActionsInput = {
  client: DocMergeClient;
  workspaceId: string;
  explorer: DocsExplorer;
  online: boolean;
  deletes: Pick<DocDelete, "deleteDoc" | "draftBlockOf">;
  /** In the member's language; English without them. */
  messages?: DocRowMessages;
  describeError(error: unknown): string;
  onFailed(message: string): void;
  onOpenDocInNewTab?: (docId: string) => void;
};

type Write = { workspaceId: string; operationId: string };

const ref = {
  updateDoc: makeFunctionReference<"mutation", Write & { docId: string; patch: { title: string } }>(
    "docs:updateDoc",
  ),
  moveDoc: makeFunctionReference<"mutation", Write & { docId: string; folderId: string | null }>(
    "docs:moveDoc",
  ),
  updateFolder: makeFunctionReference<
    "mutation",
    Write & { folderId: string; name?: string; parentFolderId?: string | null }
  >("docFolders:updateDocFolder"),
  archiveFolder: makeFunctionReference<"mutation", Write & { folderId: string }>(
    "docFolders:archiveDocFolder",
  ),
};

export function useDocRowActions(input: UseDocRowActionsInput) {
  const { engine } = useSyncEngine();
  const members = useReplicaRows("members");
  // Read through this ref, or a menu left open writes with stale values: docs/features/docs-bank.md
  const latest = useRef(input);
  latest.current = input;

  const writes = useMemo(() => {
    const synced = () => engine.syncOnce().catch(() => undefined);
    const base = () => ({
      workspaceId: latest.current.workspaceId,
      operationId: newLogicalId(),
    });
    const orThrow = async (run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        throw new Error(latest.current.describeError(error));
      }
      await synced();
    };
    const orReport = (run: () => Promise<unknown>) =>
      void orThrow(run).catch((error: Error) => latest.current.onFailed(error.message));
    return {
      onRenameDoc: (docId: string, title: string) =>
        orThrow(() =>
          latest.current.client.mutation(ref.updateDoc, { ...base(), docId, patch: { title } }),
        ),
      onMoveDoc: (docId: string, folderId: string | null) =>
        orReport(() => latest.current.client.mutation(ref.moveDoc, { ...base(), docId, folderId })),
      onRenameFolder: (folderId: string, name: string) =>
        orThrow(() =>
          latest.current.client.mutation(ref.updateFolder, { ...base(), folderId, name }),
        ),
      onMoveFolder: (folderId: string, parentFolderId: string | null) =>
        orReport(() =>
          latest.current.client.mutation(ref.updateFolder, {
            ...base(),
            folderId,
            parentFolderId,
          }),
        ),
      onDeleteFolder: (folderId: string) =>
        orReport(() => latest.current.client.mutation(ref.archiveFolder, { ...base(), folderId })),
      onDeleteDoc: (docId: string) => {
        const { explorer, deletes } = latest.current;
        if (explorer.state !== "ready") return;
        const row = explorer.docs.find((entry) => entry.id === docId);
        // See docs/features/docs-bank.md
        if (row !== undefined) deletes.deleteDoc(replicaDocView(row, true));
      },
    };
  }, [engine]);

  const messages = input.messages ?? DEFAULT_MESSAGES;
  const memberId = input.explorer.state === "ready" ? input.explorer.memberId : undefined;
  const role = members?.find((row) => row.id === memberId)?.data.role;
  return {
    ...writes,
    writeBlock: input.online ? null : messages.offline,
    deleteDocBlock: input.deletes.draftBlockOf,
    folderBlock: (scopeKey: string) =>
      scopeKey === "ws" && role === "member" ? messages.adminOnly : null,
    ...(input.onOpenDocInNewTab === undefined
      ? {}
      : { onOpenDocInNewTab: input.onOpenDocInNewTab }),
  };
}
