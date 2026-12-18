import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { env } from "@/env/client";
import { errorMessage } from "@/lib/convex-errors";
import {
  AgentsView,
  KeysTable,
  type AgentKeyView,
  type AgentView,
  type MintInput,
  type MintedKey,
} from "./agents-view";

/** Runs a mutation and toasts its error. Re-throws so a caller can keep its form open. */
async function attempt<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    toast.error(errorMessage(error));
    throw error;
  }
}

/** The keys of one agent, by prefix. Revoking is one mutation: the key's next call is a 401. */
function AgentKeys({
  workspaceId,
  agent,
  teams,
}: {
  workspaceId: string;
  agent: AgentView;
  teams: { teamId: string; name: string }[];
}) {
  const keys = useQuery(convexQuery(api.agents.listAgentKeys, { workspaceId, agentId: agent.id }));
  const revoke = useMutation(api.agents.revokeAgentKey);
  if (keys.data === undefined) return null;
  return (
    <KeysTable
      keys={keys.data as AgentKeyView[]}
      teams={teams}
      // The render clock only labels an expired key; the server decides what works.
      now={Date.now()}
      onRevoke={async (keyId) => {
        await attempt(() => revoke({ workspaceId, agentId: agent.id, keyId })).then(
          () => toast.success("Key revoked"),
          () => undefined,
        );
      }}
    />
  );
}

/** The data side of Settings → Agents: the member's own agents and keys, all through live queries. */
export function AgentsSettings({ workspaceId }: { workspaceId: string }) {
  const agents = useQuery(convexQuery(api.agents.listAgents, { workspaceId }));
  const teamRows = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const create = useMutation(api.agents.createAgent);
  const archive = useMutation(api.agents.archiveAgent);
  const mint = useMutation(api.agents.mintAgentKey);

  // Only teams the member is in can scope a key (the server refuses the others).
  const teams = (teamRows.data ?? []).filter((team) => team.isMember);
  if (agents.data === undefined) return null;

  return (
    <AgentsView
      agents={agents.data as AgentView[]}
      teams={teams}
      siteUrl={env.VITE_CONVEX_SITE_URL}
      // Key rows name every team, also one the member has left since minting.
      renderKeys={(agent) => (
        <AgentKeys workspaceId={workspaceId} agent={agent} teams={teamRows.data ?? []} />
      )}
      onCreate={async (name) => {
        await attempt(() => create({ workspaceId, name }));
      }}
      onArchive={async (agentId) => {
        await attempt(() => archive({ workspaceId, agentId })).then(
          () => toast.success("Agent archived. Its keys are revoked."),
          () => undefined,
        );
      }}
      onMint={async (agentId, input: MintInput): Promise<MintedKey> => {
        const { key, keyPrefix } = await attempt(() =>
          mint({
            workspaceId,
            agentId,
            scopes: input.scopes,
            personalScope: input.personalScope,
            expiresInDays: input.expiresInDays,
            ...(input.label === undefined ? {} : { label: input.label }),
            ...(input.teamIds === undefined ? {} : { teamIds: input.teamIds }),
          }),
        );
        return { key, keyPrefix };
      }}
    />
  );
}
