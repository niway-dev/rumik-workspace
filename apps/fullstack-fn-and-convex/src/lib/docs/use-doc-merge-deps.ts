import { useConvex } from "convex/react";
import { useCallback, useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { blocksOfDoc } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { blocksToMarkdown } from "@rumik/markdown";
import {
  createConvexDocCollabApi,
  loadLiveOtBody,
  saveBodyOverOt,
  unpublishedOriginCopy,
  type UnpublishedDocSummary,
} from "@rumik/sync-react";
import type { UnpublishedReminderItem } from "@rumik/web-ui";
import { errorData } from "@/lib/convex-errors";

export function copyDocBodyMarkdown(content: unknown): void {
  void navigator.clipboard?.writeText(blocksToMarkdown(blocksOfDoc(content))).catch(() => {});
}

export function toUnpublishedReminderItems(
  docs: readonly UnpublishedDocSummary[],
): UnpublishedReminderItem[] {
  return docs.map((entry) => {
    const copy = unpublishedOriginCopy(entry.origin);
    const originLabel =
      entry.origins.length <= 1
        ? copy.originLabel
        : entry.origins.map((origin) => unpublishedOriginCopy(origin).originLabel).join(" · ");
    return {
      docId: entry.docId,
      title: entry.title,
      origin: entry.origin,
      origins: entry.origins,
      originLabel,
      savedAt: entry.savedAt,
      state: entry.state,
      canOpen: entry.canOpen,
      discardConfirmMessage: copy.discardConfirmMessage,
      discardConfirmLabel: copy.discardLabel,
    };
  });
}

export function useDocMergeDeps(workspaceId: string) {
  const convex = useConvex();

  const discardChangeset = useCallback(
    async (changesetId: string) => {
      await convex.mutation(api.changesets.discardChangeset, {
        workspaceId,
        operationId: newLogicalId(),
        changesetId,
      });
    },
    [convex, workspaceId],
  );

  const deps = useMemo(
    () => ({
      loadBody: async (docId: string) =>
        (await convex.query(api.bodies.getBody, {
          workspaceId,
          rootKind: "doc",
          rootId: docId,
        })) as { rev: number; content: unknown } | null,
      loadBodyAt: async (docId: string, bodyRev: number) =>
        (await convex.query(api.docs.getDocBodyAt, {
          workspaceId,
          docId,
          bodyRev,
        })) as { rev: number; content: unknown } | null,
      saveBody: (input: {
        docId: string;
        baseRev: number;
        content: unknown;
        baseContent?: unknown;
      }) =>
        saveBodyOverOt(input, {
          save: ({ docId, baseRev, content }) =>
            convex.mutation(api.bodies.saveBody, {
              workspaceId,
              operationId: newLogicalId(),
              rootKind: "doc",
              rootId: docId,
              baseRev,
              content: content as never,
            }),
          mergeIncoming: (merge) =>
            createConvexDocCollabApi(convex, { workspaceId, docId: input.docId }).mergeIncoming(
              merge,
            ),
        }),
      isConflict: (error: unknown) =>
        errorData(error)?.code === "CONFLICT" &&
        errorData(error)?.reason !== "MERGE_CONFLICT" &&
        errorData(error)?.reason !== "BASE_UNAVAILABLE",
      isOverlap: (error: unknown) => errorData(error)?.reason === "MERGE_CONFLICT",
      loadLiveBody: async (docId: string) => {
        const liveDoc = await convex.query(api.docs.getDoc, { workspaceId, docId });
        return loadLiveOtBody(
          createConvexDocCollabApi(convex, { workspaceId, docId }),
          liveDoc?.otSession?.epoch,
        );
      },
    }),
    [convex, workspaceId],
  );

  return { deps, discardChangeset };
}
