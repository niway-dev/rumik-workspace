import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ImageUploadError, uploadAttachmentFile, useHourWindow, useUiCopy } from "@rumik/web-ui";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useUploadErrorMessage } from "@rumik/i18n/ui";

/**
 * Uploads one file (an image, a video or a PDF) for an issue (`attachments.generateUploadUrl`, the bytes, `attachments.finalize`)
 * over the sync provider's client, and resolves to its attachment id. A failure throws an `Error`
 * fit to show the member. Like a description save, it needs the connection: never an outbox item.
 */
export function useImageUpload(workspaceId: string | null, teamId: string) {
  const uploadError = useUploadErrorMessage();
  const client = useConvexClient();
  const words = useUiCopy().editor.file;
  const unavailable = useUiCopy().issues.writes.workspaceUnavailable;
  return useCallback(
    async (file: File, issueId: string, onProgress?: (fraction: number) => void) => {
      if (workspaceId === null) throw new ImageUploadError(unavailable);
      const target = { workspaceId, teamId, rootKind: "issue" as const, rootId: issueId };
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
    [client, workspaceId, teamId, unavailable, words],
  );
}

/** The signed URLs and file facts (`{ urls, files }`) of an issue's attachments; `undefined` while loading, offline or when skipped. */
export function useIssueImageUrls(workspaceId: string | null, issueId: string, skip: boolean) {
  const window = useHourWindow();
  const result = useLiveQuery(
    api.attachments.resolveUrls,
    skip || workspaceId === null
      ? "skip"
      : { workspaceId, rootKind: "issue", rootId: issueId, window },
  );
  return result;
}
