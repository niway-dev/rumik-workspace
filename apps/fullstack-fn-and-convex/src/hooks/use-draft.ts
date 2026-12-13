import { useConvex } from "convex/react";
import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaDraft, type DraftServer, type ReplicaDraft } from "@rumik/sync-react";

export type OpenDraft = ReplicaDraft;

/**
 * The member's private draft on the web: the shared `useReplicaDraft` over this app's Convex
 * client, which runs the two live mutations (publish and discard). Reads and appends go through
 * the replica, so a reload paints the draft before Convex answers and an offline edit is queued.
 */
export function useOpenDraft(workspaceId: string): OpenDraft {
  const client = useConvex();
  const server = useMemo<DraftServer>(
    () => ({
      isConnected: () => client.connectionState().isWebSocketConnected,
      publishChangeset: (args) => client.mutation(api.changesets.publishChangeset, args),
      discardChangeset: (args) => client.mutation(api.changesets.discardChangeset, args),
    }),
    [client],
  );
  return useReplicaDraft(workspaceId, server);
}
