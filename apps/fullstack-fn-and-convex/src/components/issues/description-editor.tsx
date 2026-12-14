import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { DescriptionEditorView } from "@rumik/web-ui";

import { useIssueBody } from "@/hooks/use-issue-body";
import { errorData, errorMessage } from "@/lib/convex-errors";

type Props = {
  workspaceId: string;
  issueId: string;
  /** The issue is in a team the member is in: its body comes from the sync engine. */
  warm: boolean;
  /** An admin outside the team: the body is shown, never edited. */
  readOnly?: boolean;
};

/**
 * The issue description on the web: the shared editor view over the issue's body. It reads the body
 * only while the peek is open and writes with live mutations, never outbox items.
 */
export function DescriptionEditor({ workspaceId, issueId, warm, readOnly = false }: Props) {
  const body = useIssueBody({ workspaceId, issueId, warm });
  const saveBody = useMutation(api.bodies.saveBody);

  return (
    <DescriptionEditorView
      // The editor loads one body for its whole life: a stale copy is shown read-only, and the
      // fresh one mounts a new editor instead of being ignored.
      key={body.stale ? "stale" : "fresh"}
      body={body.data}
      readOnly={readOnly || body.stale}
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
