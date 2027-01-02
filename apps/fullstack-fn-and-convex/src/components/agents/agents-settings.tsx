import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import {
  AgentsView,
  DEFAULT_AGENTS_COPY,
  KeysTable,
  type AgentKeyView,
  type AgentView,
  type MintInput,
  type MintedKey,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { PEOPLE_IMPORT_NOTICE } from "@rumik/domain/people";
import { detectLocaleWeb } from "@rumik/i18n/web";

import { env } from "@/env/client";
import { errorMessage } from "@/lib/convex-errors";

/** Runs a write of a button with no form of its own: its refusal and its success are toasts. */
function toasted(action: Promise<unknown>, done: string): void {
  void action.then(
    () => toast.success(done),
    (error: unknown) => toast.error(errorMessage(error)),
  );
}

/** A write a dialog waits for: the dialog stays open and says the refusal itself. */
async function inDialog<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (error) {
    throw new Error(errorMessage(error));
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
      agentName={agent.name}
      keys={keys.data as AgentKeyView[]}
      teams={teams}
      // The render clock only labels an expired key; the server decides what works.
      now={Date.now()}
      onRevoke={(keyId) =>
        toasted(revoke({ workspaceId, agentId: agent.id, keyId }), "Key revoked")
      }
    />
  );
}

/** The data side of Settings → Agents: the member's own agents and keys, all through live queries. */
export function AgentsSettings({
  workspaceId,
  target,
  targetKey,
}: {
  workspaceId: string;
  target?: string | null;
  targetKey?: unknown;
}) {
  const agents = useQuery(convexQuery(api.agents.listAgents, { workspaceId }));
  const teamRows = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const create = useMutation(api.agents.createAgent);
  const archive = useMutation(api.agents.archiveAgent);
  const mint = useMutation(api.agents.mintAgentKey);

  // This screen is in English; the consent notice follows the reader's language.
  const copy = {
    ...DEFAULT_AGENTS_COPY,
    mint: { ...DEFAULT_AGENTS_COPY.mint, peopleNotice: PEOPLE_IMPORT_NOTICE[detectLocaleWeb()] },
  };

  return (
    <AgentsView
      copy={copy}
      agents={agents.data as AgentView[] | undefined}
      // Only teams the member is in can scope a key (the server refuses the others).
      teams={(teamRows.data ?? []).filter((team) => team.isMember)}
      siteUrl={env.VITE_CONVEX_SITE_URL}
      target={target}
      targetKey={targetKey}
      // Key rows name every team, also one the member has left since minting.
      renderKeys={(agent) => (
        <AgentKeys workspaceId={workspaceId} agent={agent} teams={teamRows.data ?? []} />
      )}
      onCreate={async (name) => {
        await inDialog(create({ workspaceId, name }));
      }}
      onArchive={(agentId) =>
        toasted(archive({ workspaceId, agentId }), "Agent archived. Its keys are revoked.")
      }
      onMint={async (agentId, input: MintInput): Promise<MintedKey> => {
        const { key, keyPrefix } = await inDialog(
          mint({
            workspaceId,
            agentId,
            scopes: input.scopes,
            personalScope: input.personalScope,
            expiresInDays: input.expiresInDays,
            ...(input.label === undefined ? {} : { label: input.label }),
            ...(input.teamIds === undefined ? {} : { teamIds: input.teamIds }),
            ...(input.peopleNoticeVersion === undefined
              ? {}
              : { peopleNoticeVersion: input.peopleNoticeVersion }),
          }),
        );
        return { key, keyPrefix };
      }}
    />
  );
}
