import { useMutation } from "convex/react";
import { useMemo } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { DescriptionEditorView } from "@rumik/web-ui";

import { useIssueBody } from "@/hooks/use-issue-body";
import { useImageUpload, useIssueImageUrls } from "@/hooks/use-issue-images";
import { useCanReachServer } from "@/hooks/use-online";
import { errorData, errorMessage } from "@/lib/convex-errors";

type Props = {
  workspaceId: string;
  issueId: string;
  /** The issue is in a team the member is in: its body comes from the sync engine. */
  warm: boolean;
  /** The issue's team: an upload is checked against it. */
  teamId: string;
  /** An admin outside the team: the body is shown, never edited. */
  readOnly?: boolean;
};

/**
 * The issue description on the web: the shared editor view over the issue's body. It reads the body
 * only while the peek is open and writes with live mutations, never outbox items.
 */
export function DescriptionEditor({ workspaceId, issueId, teamId, warm, readOnly = false }: Props) {
  const body = useIssueBody({ workspaceId, issueId, warm });
  const saveBody = useMutation(api.bodies.saveBody);
  const online = useCanReachServer();
  const uploadImage = useImageUpload(workspaceId, teamId);
  // Offline there is no signed URL to fetch: an image shows its alt text and a file block its name
  // with "Needs a connection".
  const resolved = useIssueImageUrls(workspaceId, issueId, !online);
  const images = useMemo(
    () => ({
      unavailable: online ? null : "You're offline. Images need a connection.",
      upload: (file: File, onProgress?: (fraction: number) => void) =>
        uploadImage(file, issueId, onProgress),
      urls: resolved?.urls,
      files: resolved?.files,
      offline: !online,
      notify: (message: string) => toast.error(message),
    }),
    [online, uploadImage, issueId, resolved],
  );

  return (
    <DescriptionEditorView
      // The editor loads one body for its whole life: a stale copy is shown read-only, and the
      // fresh one mounts a new editor instead of being ignored.
      key={body.stale ? "stale" : "fresh"}
      // The peek's `IssuePeekDescription` titles the section, as on desktop.
      heading={null}
      body={body.data}
      readOnly={readOnly || body.stale}
      images={images}
      onNotify={(message, kind) => (kind === "error" ? toast.error(message) : toast(message))}
      onSave={async ({ content, baseRev }) => {
        try {
          const result = await saveBody({
            workspaceId,
            operationId: newLogicalId(),
            rootKind: "issue",
            rootId: issueId,
            baseRev,
            content: content as never,
          });
          await body.forget().catch(() => {});
          return { status: "saved", rev: result.rev };
        } catch (error) {
          if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
          toast.error(errorMessage(error));
          return { status: "failed" };
        }
      }}
      onReload={async () => {
        const fresh = await body.refetch();
        // A failed refetch keeps the previous (stale) data: loading it would discard the edits for nothing.
        if (fresh.isError || fresh.data === undefined) return undefined;
        return fresh.data;
      }}
    />
  );
}
