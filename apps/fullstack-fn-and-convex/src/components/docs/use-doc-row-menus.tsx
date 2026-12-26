import { useNavigate, useSearch } from "@tanstack/react-router";
import { useConvex } from "convex/react";
import { toast } from "sonner";
import { useDocDelete, useDocRowActions, type DocsExplorer } from "@rumik/sync-react";
import { DocDeleteDialog, toastRemoved, toastUndoFailed } from "@rumik/web-ui";

import { docWriteErrorMessage, errorMessage } from "@/lib/convex-errors";
import { parseDocsSearch } from "@/lib/docs/docs-nav";
import { useDocsNavigate } from "@/lib/docs/use-docs-navigate";
import { useOnline } from "@/lib/docs/use-online";

export function useDocRowMenus({
  slug,
  workspaceId,
  teamKey,
  explorer,
}: {
  slug: string;
  workspaceId: string;
  teamKey: string | undefined;
  explorer: DocsExplorer;
}) {
  const client = useConvex();
  const online = useOnline();
  const navigate = useNavigate();
  const goDocs = useDocsNavigate(slug, teamKey);
  const search = parseDocsSearch(useSearch({ strict: false }) as Record<string, unknown>);
  const openTrash = () => void navigate({ to: "/w/$slug/trash", params: { slug } });
  const deletes = useDocDelete({
    client,
    workspaceId,
    doc: null,
    online,
    describeError: errorMessage,
    onDeleted: ({ docId, title, undo }) => {
      if (search.doc === docId) void goDocs({ tab: search.tab });
      toastRemoved({
        message: `“${title}” moved to Trash`,
        onUndo: undo,
        onOpenTrash: openTrash,
      });
    },
    onFailed: (message) => toast.error(message),
    onUndoFailed: (message) => toastUndoFailed({ message, onOpenTrash: openTrash }),
  });
  const rowActions = useDocRowActions({
    client,
    workspaceId,
    explorer,
    online,
    deletes,
    describeError: docWriteErrorMessage,
    onFailed: (message) => toast.error(message),
  });
  return { rowActions, dialog: <DocDeleteDialog {...deletes.confirm} /> };
}
