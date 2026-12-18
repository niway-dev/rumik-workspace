import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useConvex, useMutation } from "convex/react";
import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { uploadAttachmentFile, useHourWindow } from "@rumik/web-ui";

import { uploadErrorMessage } from "@/lib/convex-errors";

/**
 * Uploads one file (an image, a video or a PDF) for an issue (`attachments.generateUploadUrl`, the bytes, `attachments.finalize`)
 * and resolves to its attachment id. A failure throws an `Error` fit to show the member.
 */
export function useImageUpload(workspaceId: string, teamId: string) {
  const generateUploadUrl = useMutation(api.attachments.generateUploadUrl);
  const convex = useConvex();
  return useCallback(
    async (file: File, issueId: string, onProgress?: (fraction: number) => void) => {
      const target = { workspaceId, teamId, rootKind: "issue" as const, rootId: issueId };
      try {
        return await uploadAttachmentFile(
          file,
          {
            generateUploadUrl: (declared) => generateUploadUrl({ ...target, ...declared } as never),
            finalize: (ref) =>
              convex.action(api.attachments.finalize, { ...target, ...ref } as never),
          },
          onProgress,
        );
      } catch (error) {
        throw new Error(uploadErrorMessage(error));
      }
    },
    [workspaceId, teamId, generateUploadUrl, convex],
  );
}

/** The signed URLs and file facts (`{ urls, files }`) of an issue's attachments; `undefined` while loading or when the query is skipped. */
export function useIssueImageUrls(workspaceId: string, issueId: string, skip = false) {
  const window = useHourWindow();
  const result = useQuery(
    convexQuery(
      api.attachments.resolveUrls,
      skip ? "skip" : { workspaceId, rootKind: "issue", rootId: issueId, window },
    ),
  );
  return result.data;
}
