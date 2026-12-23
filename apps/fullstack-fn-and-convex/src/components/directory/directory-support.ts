import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import { CAPABILITY_ROLES, CAPABILITY_ROLE_LABELS, ROLE_CAPABILITIES } from "@rumik/domain/access";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { AgentsSource } from "@rumik/sync-react";

import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";
import { useOnline } from "@/lib/docs/use-online";

/** The table behind "What each role can do", in the shape the shared components take. */
export const CAPABILITIES = {
  rows: ROLE_CAPABILITIES,
  roles: CAPABILITY_ROLES.map((id) => ({ id, label: CAPABILITY_ROLE_LABELS[id] })),
};

/**
 * The workspace's agents from the one guarded query, or `undefined` while it loads or the browser
 * is offline: the pages then say the agents need a connection and render the rest from the replica.
 */
export function useWorkspaceAgents(workspaceId: string, enabled = true): AgentsSource {
  const online = useOnline();
  const agents = useQuery(
    convexQuery(api.agents.listWorkspaceAgents, enabled ? { workspaceId } : "skip"),
  );
  return online ? agents.data : undefined;
}

/**
 * A live directory write. Offline it refuses with a toast without invoking the mutation, so
 * nothing is left waiting for a reconnect; a refusal from the server is toasted too.
 */
export function useDirectoryAction(): (action: () => Promise<unknown>) => Promise<boolean> {
  const online = useCanReachServer();
  return useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      if (!online) {
        toast.error("This needs a connection.");
        return false;
      }
      try {
        await action();
        return true;
      } catch (error) {
        toast.error(errorMessage(error));
        return false;
      }
    },
    [online],
  );
}
