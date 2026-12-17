import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useConvex, useMutation } from "convex/react";
import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { uploadImageFile, useHourWindow } from "@rumik/web-ui";

import { uploadErrorMessage } from "@/lib/convex-errors";

/**
 * Uploads one image for a doc (`attachments.generateUploadUrl`, the bytes, `attachments.finalize`):
 * the issue pipeline with the doc as the root. The doc exists already, so there is no team to name.
 * Resolves to the attachment id; a failure throws an `Error` fit to show the member.
 */
export function useDocImageUpload(workspaceId: string) {
  const generateUploadUrl = useMutation(api.attachments.generateUploadUrl);
  const convex = useConvex();
  return useCallback(
    async (file: File, docId: string) => {
      const target = { workspaceId, rootKind: "doc" as const, rootId: docId };
      try {
        return await uploadImageFile(file, {
          generateUploadUrl: (declared) => generateUploadUrl({ ...target, ...declared } as never),
          finalize: (ref) =>
            convex.action(api.attachments.finalize, { ...target, ...ref } as never),
        });
      } catch (error) {
        throw new Error(uploadErrorMessage(error));
      }
    },
    [workspaceId, generateUploadUrl, convex],
  );
}

/** The signed URLs of a doc's images; `undefined` while loading or when the query is skipped. */
export function useDocImageUrls(workspaceId: string, docId: string, skip = false) {
  const window = useHourWindow();
  const result = useQuery(
    convexQuery(
      api.attachments.resolveUrls,
      skip ? "skip" : { workspaceId, rootKind: "doc", rootId: docId, window },
    ),
  );
  return result.data?.urls;
}
