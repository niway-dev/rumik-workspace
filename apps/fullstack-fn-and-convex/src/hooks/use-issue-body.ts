import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { api } from "@rumik/convex-api/convex/_generated/api";

export type IssueBody = { rev: number; content: unknown };

export type IssueBodyResult = {
  /** `undefined` while loading, `null` when the issue has no body yet. */
  data: IssueBody | null | undefined;
  /**
   * `data` is the stored copy shown while the server's is still on its way (or unreachable). The
   * editor loads a body once, so the caller shows it read-only and remounts on the fresh one.
   */
  stale: boolean;
  /** The latest answer after asking the source again. A failure keeps the previous data. */
  refetch(): Promise<{ data: IssueBody | null | undefined; isError: boolean }>;
  /**
   * Call after a successful save. The stored copy is now older than the server's, and the feed may
   * not have said so yet: dropping it makes the next open fetch instead of serving the old text.
   */
  forget(): Promise<void>;
};

/**
 * The body of an issue. A warm team reads it through an engine body session (`openBodySession`:
 * the stored row while its head has not moved; a stale one is replaced by the fetch when that
 * answers within 150 ms, else shown as `stale` first); an admin outside the team keeps the live
 * query.
 * Only one of the two runs: a warm team passes `"skip"`, because `enabled: false` is ignored by the
 * Convex query client and the subscription would still open.
 */
export function useIssueBody(args: {
  workspaceId: string;
  issueId: string;
  warm: boolean;
}): IssueBodyResult {
  const { workspaceId, issueId, warm } = args;
  const { engine, store } = useSyncEngine();
  const live = useQuery(
    convexQuery(
      api.bodies.getBody,
      warm ? "skip" : { workspaceId, rootKind: "issue", rootId: issueId },
    ),
  );

  // Tagged with its issue: a render with a new `issueId` must not return the previous issue's body
  // before the effect below has reset it.
  const [local, setLocalState] = useState<{
    issueId: string;
    body: IssueBody | null | undefined;
    stale: boolean;
  }>({ issueId, body: undefined, stale: false });
  const setLocal = useCallback(
    (body: IssueBody | null | undefined, id: string) =>
      setLocalState({ issueId: id, body, stale: false }),
    [],
  );
  // A session ends and restarts with the connection: a stale body shown offline is replaced by the
  // fresh one once the engine can fetch it.
  const online = useSyncStatus().state !== "offline";
  // A reload that finishes after the issue changed must not write into the next issue's state.
  const current = useRef(issueId);
  current.current = issueId;

  useEffect(() => {
    if (!warm) return;
    // Another issue starts over; the same one (the session restarted) keeps what is on screen.
    setLocalState((previous) =>
      previous.issueId === issueId ? previous : { issueId, body: undefined, stale: false },
    );
    const session = engine.openBodySession(issueId, {
      onData: ({ body, stale }) =>
        setLocalState((previous) =>
          // A body already on screen is only replaced by a fresh one: a stale answer (the
          // connection dropped and the session reopened) must not turn an editor read-only.
          stale && previous.issueId === issueId && previous.body !== undefined
            ? previous
            : { issueId, body, stale },
        ),
      // A failed first load stays "loading": the editor stays read-only instead of showing an
      // empty body that a save would then overwrite the real one with.
    });
    return () => session.close();
    // `online` restarts the session: the engine decides again what it can answer.
  }, [engine, issueId, online, warm]);

  const refetch = useCallback(async () => {
    if (!warm) {
      const fresh = await live.refetch();
      return { data: fresh.data as IssueBody | null | undefined, isError: fresh.isError };
    }
    const id = issueId;
    try {
      // Reload asks the server: a stored copy, or a pull that failed, must never stand in for it,
      // because the caller discards the typed text when this succeeds. Offline it is an error.
      await engine.syncOnce().catch(() => {});
      const body = await engine.openBody(id, { force: true });
      if (current.current === id) setLocal(body, id);
      return { data: body, isError: false };
    } catch {
      return { data: undefined, isError: true };
    }
  }, [engine, issueId, live, setLocal, warm]);

  const forget = useCallback(async () => {
    if (warm) await store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: issueId }] });
  }, [store, issueId, warm]);

  const warmData = local.issueId === issueId ? local.body : undefined;
  return {
    data: warm ? warmData : (live.data as IssueBody | null | undefined),
    stale: warm && local.issueId === issueId && local.stale,
    refetch,
    forget,
  };
}
