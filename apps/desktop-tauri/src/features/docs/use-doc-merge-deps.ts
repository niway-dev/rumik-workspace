import { useCallback, useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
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
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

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
  const client = useConvexClient();

  const discardChangeset = useCallback(
    async (changesetId: string) => {
      await client.mutation(api.changesets.discardChangeset, {
        workspaceId,
        operationId: newLogicalId(),
        changesetId,
      });
    },
    [client, workspaceId],
  );

  const deps = useMemo(
    () => ({
      loadBody: async (id: string) =>
        (await client.query(api.bodies.getBody, {
          workspaceId,
          rootKind: "doc",
          rootId: id,
        })) as { rev: number; content: unknown } | null,
      loadBodyAt: async (id: string, bodyRev: number) =>
        (await client.query(api.docs.getDocBodyAt, {
          workspaceId,
          docId: id,
          bodyRev,
        })) as { rev: number; content: unknown } | null,
      saveBody: (input: {
        docId: string;
        baseRev: number;
        content: unknown;
        baseContent?: unknown;
      }) =>
        saveBodyOverOt(input, {
          save: ({ docId: id, baseRev, content }) =>
            client.mutation(api.bodies.saveBody, {
              workspaceId,
              operationId: newLogicalId(),
              rootKind: "doc",
              rootId: id,
              baseRev,
              content: content as never,
            }),
          mergeIncoming: (merge) =>
            createConvexDocCollabApi(client, { workspaceId, docId: input.docId }).mergeIncoming(
              merge,
            ),
        }),
      isConflict: (error: unknown) =>
        errorData(error)?.code === "CONFLICT" &&
        errorData(error)?.reason !== "MERGE_CONFLICT" &&
        errorData(error)?.reason !== "BASE_UNAVAILABLE",
      isOverlap: (error: unknown) => errorData(error)?.reason === "MERGE_CONFLICT",
      loadLiveBody: async (id: string) => {
        const current = await client.query(api.docs.getDoc, { workspaceId, docId: id });
        return loadLiveOtBody(
          createConvexDocCollabApi(client, { workspaceId, docId: id }),
          current?.otSession?.epoch,
        );
      },
    }),
    [client, workspaceId],
  );

  return { deps, discardChangeset };
}
