import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CAPABILITY_ROLES, CAPABILITY_ROLE_LABELS, ROLE_CAPABILITIES } from "@rumik/domain/access";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { useSyncStatus, type AgentsSource, type SharedOutGrant } from "@rumik/sync-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

const styles = stylex.create({
  actionError: { color: v5.danger, fontSize: typeScale.ui, margin: "8px 16px 0" },
});

/** The table behind "What each role can do", in the shape the shared components take. */
export const CAPABILITIES = {
  rows: ROLE_CAPABILITIES,
  roles: CAPABILITY_ROLES.map((id) => ({ id, label: CAPABILITY_ROLE_LABELS[id] })),
};

/** Whether the app can reach the server: the sync engine's own reading of its connection. */
export function useIsOnline(): boolean {
  return useSyncStatus().state !== "offline";
}

/**
 * The workspace's agents from the one guarded query, or `undefined` while it loads or the app is
 * offline: the pages then say the agents need a connection and render the rest from the replica.
 */
export function useWorkspaceAgents(workspaceId: string): AgentsSource {
  const online = useIsOnline();
  const agents = useLiveQuery(api.agents.listWorkspaceAgents, online ? { workspaceId } : "skip");
  return online ? agents : undefined;
}

/**
 * Runs one live write and keeps its refusal for the page to show, as the screens do on the web
 * (which toasts it). Offline there is no write: Convex would hold the mutation until it
 * reconnects, which a member who clicked "Join" would not expect. A translated page passes its own
 * words for the two refusals; the default is the English copy.
 */
export function useAction(words?: { offline: string; failure(error: unknown): string }) {
  const online = useIsOnline();
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      setError(null);
      if (!online) {
        setError(words?.offline ?? "This needs a connection.");
        return false;
      }
      try {
        await action();
        return true;
      } catch (failure) {
        setError((words?.failure ?? errorMessage)(failure));
        return false;
      }
    },
    [online, words],
  );
  return { error, run, clear: () => setError(null) };
}

/** The refusal of the last write, above the page it came from. */
export function ActionError({ message }: { message: string | null }): ReactNode {
  if (message === null) return null;
  return (
    <p role="alert" {...stylex.props(styles.actionError)}>
      {message}
    </p>
  );
}

/**
 * The docs a team lends to other teams, asked one doc at a time from `listDocGrants` (grants sync
 * only to the grantee, so the source team's replica does not hold them) and kept live. `undefined`
 * while any answer is loading or the app is offline; a failed answer counts as no grants, so the
 * page does not claim a connection problem the server did not report.
 */
export function useSharedOut(
  workspaceId: string,
  docIds: readonly string[],
): readonly SharedOutGrant[] | undefined {
  const online = useIsOnline();
  const client = useConvexClient();
  const [answer, setAnswer] = useState<readonly SharedOutGrant[] | undefined>(undefined);
  const key = docIds.join("|");
  useEffect(() => {
    if (!online) {
      setAnswer(undefined);
      return;
    }
    const watches = docIds.map((docId) => ({
      docId,
      watch: client.watchQuery(api.docGrants.listDocGrants, { workspaceId, docId }),
    }));
    const read = () => {
      const grants: SharedOutGrant[] = [];
      for (const { docId, watch } of watches) {
        let result: ReturnType<typeof watch.localQueryResult>;
        try {
          result = watch.localQueryResult();
        } catch {
          // A failed answer counts as no grants.
          continue;
        }
        if (result === undefined) return setAnswer(undefined);
        for (const grant of result) {
          grants.push({ docId, granteeTeamId: grant.granteeTeamId, role: grant.role });
        }
      }
      setAnswer(grants);
    };
    const unsubscribes = watches.map(({ watch }) => watch.onUpdate(read));
    read();
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
    // `docIds` is stood for by `key`: a new array with the same ids must not resubscribe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, online, workspaceId, key]);
  return online ? answer : undefined;
}
