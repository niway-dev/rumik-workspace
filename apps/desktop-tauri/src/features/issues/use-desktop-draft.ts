import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaDraft, type DraftServer, type ReplicaDraft } from "@rumik/sync-react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

export type DesktopDraft = ReplicaDraft;

/**
 * The member's private draft on the desktop: the shared `useReplicaDraft` over this app's Convex
 * client, which runs the two live mutations (publish and discard).
 */
export function useDesktopDraft(workspaceId: string | null): DesktopDraft {
  const client = useConvexClient();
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
