import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useSyncStatus, type AgentsSource, type SharedOutGrant } from "@rumik/sync-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useErrorMessage } from "@rumik/i18n/ui";
import { useUiCopy } from "@rumik/web-ui";

const styles = stylex.create({
  actionError: { color: v5.danger, fontSize: typeScale.ui, margin: "8px 16px 0" },
});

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
  const errorMessage = useErrorMessage();
  const needsConnection = useUiCopy().feedback.app.needsConnection;
  const online = useIsOnline();
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      setError(null);
      if (!online) {
        setError(words?.offline ?? needsConnection);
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
    [online, words, errorMessage, needsConnection],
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

const NO_GRANTS: readonly SharedOutGrant[] = [];

function useSharedOutOfTeam(
  workspaceId: string,
  teamId: string | undefined,
): readonly SharedOutGrant[] | "failed" | undefined {
  const client = useConvexClient();
  const [answer, setAnswer] = useState<{
    teamId: string;
    grants: readonly SharedOutGrant[] | "failed";
  }>();
  useEffect(() => {
    if (teamId === undefined) {
      setAnswer(undefined);
      return;
    }
    const watch = client.watchQuery(api.docGrants.listSharedOut, { workspaceId, teamId });
    let logged = false;
    const read = () => {
      try {
        const grants = watch.localQueryResult();
        setAnswer(grants === undefined ? undefined : { teamId, grants });
      } catch (error) {
        if (!logged) {
          console.warn("[directory] docGrants:listSharedOut failed, asking per doc", error);
        }
        logged = true;
        setAnswer({ teamId, grants: "failed" });
      }
    };
    const unsubscribe = watch.onUpdate(read);
    read();
    return unsubscribe;
  }, [client, workspaceId, teamId]);
  return answer !== undefined && answer.teamId === teamId ? answer.grants : undefined;
}

function useSharedOutByDoc(
  workspaceId: string,
  docIds: readonly string[] | undefined,
): readonly SharedOutGrant[] | undefined {
  const client = useConvexClient();
  const [answer, setAnswer] = useState<readonly SharedOutGrant[] | undefined>(undefined);
  const key = docIds?.join("|");
  useEffect(() => {
    if (docIds === undefined) {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, workspaceId, key]);
  return answer;
}

/** See `docs/features/workspace-and-teams.md` (team overview, "shared out"). */
export function useSharedOut(
  workspaceId: string,
  teamId: string | undefined,
  docIds: readonly string[],
): readonly SharedOutGrant[] | undefined {
  const online = useIsOnline();
  const whole = useSharedOutOfTeam(workspaceId, online ? teamId : undefined);
  const byDoc = useSharedOutByDoc(workspaceId, online && whole === "failed" ? docIds : undefined);
  if (!online) return undefined;
  if (teamId === undefined) return NO_GRANTS;
  return whole === "failed" ? byDoc : whole;
}
