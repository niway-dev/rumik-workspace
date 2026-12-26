import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ImageUploadError, uploadAttachmentFile, useHourWindow, useUiCopy } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useLiveQuery } from "./use-live-query";
import { useUploadErrorMessage } from "@rumik/i18n/ui";

/**
 * Uploads one file (an image, a video or a PDF) for a doc (`attachments.generateUploadUrl`, the bytes, `attachments.finalize`)
 * over the sync provider's client: the issue pipeline with the doc as the root, so there is no team
 * to name. It resolves to the attachment id; a failure throws an `Error` fit to show the member.
 * Like a body save, it needs the connection: never an outbox item.
 */
export function useDocImageUpload(workspaceId: string | null) {
  const uploadError = useUploadErrorMessage();
  const client = useConvexClient();
  const copy = useUiCopy();
  const words = copy.editor.file;
  const unavailable = copy.issues.writes.workspaceUnavailable;
  return useCallback(
    async (file: File, docId: string, onProgress?: (fraction: number) => void) => {
      if (workspaceId === null) throw new ImageUploadError(unavailable);
      const target = { workspaceId, rootKind: "doc" as const, rootId: docId };
      try {
        return await uploadAttachmentFile(
          file,
          {
            generateUploadUrl: (declared) =>
              client.mutation(api.attachments.generateUploadUrl, {
                ...target,
                ...declared,
              } as never),
            finalize: (ref) =>
              client.action(api.attachments.finalize, { ...target, ...ref } as never),
          },
          onProgress,
          words,
        );
      } catch (error) {
        throw new Error(uploadError(error, file));
      }
    },
    [client, workspaceId, words, unavailable],
  );
}

/** The signed URLs and file facts (`{ urls, files }`) of a doc's attachments; `undefined` while loading, offline or when skipped. */
export function useDocImageUrls(workspaceId: string | null, docId: string, skip: boolean) {
  const window = useHourWindow();
  const result = useLiveQuery(
    api.attachments.resolveUrls,
    skip || workspaceId === null ? "skip" : { workspaceId, rootKind: "doc", rootId: docId, window },
  );
  return result;
}
