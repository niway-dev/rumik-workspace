import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { uploadErrorMessage } from "@rumik/convex-api/convex/lib/errors";
import { ImageUploadError, uploadImageFile, useHourWindow } from "@rumik/web-ui";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

/**
 * Uploads one image for an issue (`attachments.generateUploadUrl`, the bytes, `attachments.finalize`)
 * over the sync provider's client, and resolves to its attachment id. A failure throws an `Error`
 * fit to show the member. Like a description save, it needs the connection: never an outbox item.
 */
export function useImageUpload(workspaceId: string | null, teamId: string) {
  const client = useConvexClient();
  return useCallback(
    async (file: File, issueId: string) => {
      if (workspaceId === null)
        throw new ImageUploadError("The workspace is not available right now.");
      const target = { workspaceId, teamId, rootKind: "issue" as const, rootId: issueId };
      try {
        return await uploadImageFile(file, {
          generateUploadUrl: (declared) =>
            client.mutation(api.attachments.generateUploadUrl, { ...target, ...declared } as never),
          finalize: (ref) =>
            client.action(api.attachments.finalize, { ...target, ...ref } as never),
        });
      } catch (error) {
        throw new Error(uploadErrorMessage(error));
      }
    },
    [client, workspaceId, teamId],
  );
}

/** The signed URLs of an issue's images; `undefined` while loading, offline or when skipped. */
export function useIssueImageUrls(workspaceId: string | null, issueId: string, skip: boolean) {
  const window = useHourWindow();
  const result = useLiveQuery(
    api.attachments.resolveUrls,
    skip || workspaceId === null
      ? "skip"
      : { workspaceId, rootKind: "issue", rootId: issueId, window },
  );
  return result?.urls;
}
