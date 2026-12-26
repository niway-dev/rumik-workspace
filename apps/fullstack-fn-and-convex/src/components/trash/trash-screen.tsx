import { useConvex } from "convex/react";
import { useCallback, useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  DEFAULT_TRASH_MESSAGES,
  DEFAULT_TRASH_PURGE_MESSAGES,
  useTrash,
  useTrashActions,
  useTrashPurge,
  type TrashDocServer,
  type TrashPurgeServer,
} from "@rumik/sync-react";
import { PageHeader, TrashView } from "@rumik/web-ui";

import { PageBody } from "@/components/page";
import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";

/**
 * Archived and deleted issues and docs, read from the replica so the list draws offline. Issue
 * writes are queued; doc writes are live mutations and need a connection.
 */
export function TrashScreen({ workspaceId }: { workspaceId: string }) {
  const convex = useConvex();
  const trash = useTrash();
  const online = useCanReachServer();
  const docs = useMemo<TrashDocServer>(
    () => ({
      deleteDoc: (args) => convex.mutation(api.docs.deleteDoc, args),
      restoreDoc: (args) => convex.mutation(api.docs.restoreDoc, args),
    }),
    [convex],
  );
  const purgeServer = useMemo<TrashPurgeServer>(
    () => ({
      purgeIssues: (args) => convex.mutation(api.issues.purgeIssues, args),
      purgeDoc: (args) => convex.mutation(api.docs.purgeDoc, args),
    }),
    [convex],
  );
  const isOnline = useCallback(() => online, [online]);
  const actions = useTrashActions({
    workspaceId,
    docs,
    isOnline,
    describeError: errorMessage,
    messages: DEFAULT_TRASH_MESSAGES,
  });
  const purge = useTrashPurge({
    workspaceId,
    server: purgeServer,
    isOnline,
    describeError: errorMessage,
    messages: DEFAULT_TRASH_PURGE_MESSAGES,
  });
  const ready = trash?.state === "ready" ? trash : undefined;

  return (
    <>
      <PageHeader title="Trash" />
      <PageBody>
        <TrashView
          items={ready?.items}
          complete={ready?.complete ?? false}
          onRestore={actions.restore}
          onDelete={actions.delete}
          onPurge={purge}
        />
      </PageBody>
    </>
  );
}
