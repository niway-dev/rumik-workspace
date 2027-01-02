import * as stylex from "@stylexjs/stylex";
import {
  AgentsView,
  KeysTable,
  type AgentKeyView,
  type AgentView,
  type AgentsCopy,
  type MintedKey,
  type SettingsPageCopy,
  type TeamOption,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useAction, useIsOnline } from "@/features/directory/directory-support";
import { useLiveQuery, useLiveQueryState } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useAgentsCopy } from "./agents-copy";

const styles = stylex.create({
  notice: {
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
});

/**
 * Agents and keys on the desktop: the shared page over the same server calls as the web. Agents are
 * not in the replica, so the page needs a connection, and a write is refused without one instead of
 * waiting for it. A minted key exists only inside the dialog that shows it.
 */
export function DesktopAgentsPage({
  workspaceId,
  siteUrl,
  title,
  description,
  pageCopy,
  target,
  targetKey,
}: {
  workspaceId: string;
  /** The active deployment's Convex site origin, which the CLI and MCP commands point at. */
  siteUrl: string;
  title: string;
  description: string;
  pageCopy: SettingsPageCopy;
  target?: string | null;
  targetKey?: unknown;
}) {
  const client = useConvexClient();
  const online = useIsOnline();
  const args = online ? { workspaceId } : "skip";
  const agents = useLiveQueryState(api.agents.listAgents, args);
  const teams = useLiveQuery(api.teams.listTeams, args) ?? [];
  const {
    copy,
    errorText,
    needsConnection,
    offlineError,
    loadFailed,
    keysLoading,
    keysLoadFailed,
  } = useAgentsCopy({
    title,
    description,
  });
  const { error, run } = useAction({ offline: offlineError, failure: errorText });

  // A dialog is modal, so it says the refusal itself: it is thrown, not kept in `error`.
  const inDialog = async <T,>(action: () => Promise<T>): Promise<T> => {
    if (!online) throw new Error(offlineError);
    try {
      return await action();
    } catch (failure) {
      throw new Error(errorText(failure));
    }
  };

  return (
    <AgentsView
      copy={copy}
      pageCopy={pageCopy}
      target={target}
      targetKey={targetKey}
      siteUrl={siteUrl}
      agents={online ? (agents.value as AgentView[] | undefined) : undefined}
      unavailable={!online ? needsConnection : agents.failed ? loadFailed : undefined}
      error={error}
      // Only teams the member is in can scope a key (the server refuses the others).
      teams={teams.filter((team) => team.isMember)}
      // Key rows name every team, also one the member has left since minting.
      renderKeys={(agent) => (
        <AgentKeys
          workspaceId={workspaceId}
          agent={agent}
          teams={teams}
          copy={copy}
          loadingText={keysLoading}
          failedText={keysLoadFailed}
          onRevoke={(keyId) =>
            void run(() =>
              client.mutation(api.agents.revokeAgentKey, {
                workspaceId,
                agentId: agent.id,
                keyId,
              }),
            )
          }
        />
      )}
      onCreate={async (name) => {
        await inDialog(() => client.mutation(api.agents.createAgent, { workspaceId, name }));
      }}
      onArchive={(agentId) =>
        void run(() => client.mutation(api.agents.archiveAgent, { workspaceId, agentId }))
      }
      onMint={async (agentId, input): Promise<MintedKey> => {
        const { key, keyPrefix } = await inDialog(() =>
          client.mutation(api.agents.mintAgentKey, {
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

function AgentKeys({
  workspaceId,
  agent,
  teams,
  copy,
  loadingText,
  failedText,
  onRevoke,
}: {
  workspaceId: string;
  agent: AgentView;
  teams: TeamOption[];
  copy: AgentsCopy;
  loadingText: string;
  failedText: string;
  onRevoke(keyId: string): void;
}) {
  const keys = useLiveQueryState(api.agents.listAgentKeys, { workspaceId, agentId: agent.id });
  if (keys.value === undefined) {
    return (
      <p role="status" {...stylex.props(styles.notice)}>
        {keys.failed ? failedText : loadingText}
      </p>
    );
  }
  return (
    <KeysTable
      agentName={agent.name}
      keys={keys.value as AgentKeyView[]}
      teams={teams}
      // The render clock only labels an expired key; the server decides what works.
      now={Date.now()}
      onRevoke={onRevoke}
      copy={copy.keys}
      formatDate={copy.formatDate}
    />
  );
}
