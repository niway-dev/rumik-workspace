import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CAPABILITY_ROLES, CAPABILITY_ROLE_LABELS, ROLE_CAPABILITIES } from "@rumik/domain/access";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { AgentsSource } from "@rumik/sync-react";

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

/** Runs a mutation and turns a refusal into a toast, as the screens these pages replace did. */
export async function runAction(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error));
  }
}
