import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSyncEngine } from "@rumik/sync-react";
import { api } from "@rumik/convex-api/convex/_generated/api";

export type IssueBody = { rev: number; content: unknown };

export type IssueBodyResult = {
  /** `undefined` while loading, `null` when the issue has no body yet. */
  data: IssueBody | null | undefined;
  /** The latest answer after asking the source again. A failure keeps the previous data. */
  refetch(): Promise<{ data: IssueBody | null | undefined; isError: boolean }>;
};

/**
 * The body of an issue. A warm team reads it through the sync engine (`openBody`: the stored row
 * while its head has not moved, else a fetch); an admin outside the team keeps the live query.
 * Only one of the two runs: the other is disabled.
 */
export function useIssueBody(args: {
  workspaceId: string;
  issueId: string;
  warm: boolean;
}): IssueBodyResult {
  const { workspaceId, issueId, warm } = args;
  const { engine } = useSyncEngine();
  const live = useQuery({
    ...convexQuery(api.bodies.getBody, { workspaceId, rootKind: "issue", rootId: issueId }),
    enabled: !warm,
  });

  const [local, setLocal] = useState<IssueBody | null | undefined>(undefined);
  // A reload that finishes after the issue changed must not write into the next issue's state.
  const current = useRef(issueId);
  current.current = issueId;

  useEffect(() => {
    if (!warm) return;
    let cancelled = false;
    setLocal(undefined);
    engine
      .openBody(issueId)
      .then((body) => {
        if (!cancelled) setLocal(body);
      })
      // A failed first load stays "loading": the editor stays read-only instead of showing an
      // empty body that a save would then overwrite the real one with.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [engine, issueId, warm]);

  const refetch = useCallback(async () => {
    if (!warm) {
      const fresh = await live.refetch();
      return { data: fresh.data as IssueBody | null | undefined, isError: fresh.isError };
    }
    const id = issueId;
    try {
      // The feed may not have delivered the newer head yet: pull first so `openBody` sees it.
      await engine.syncOnce().catch(() => {});
      const body = await engine.openBody(id);
      if (current.current === id) setLocal(body);
      return { data: body, isError: false };
    } catch {
      return { data: undefined, isError: true };
    }
  }, [engine, issueId, live, warm]);

  return { data: warm ? local : (live.data as IssueBody | null | undefined), refetch };
}
