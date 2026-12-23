import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "@rumik/sync-react";
import { openIssuesByTeam } from "./web-nav";

/** `[teamId, open issues]` sorted by team: plain data, so an edit that moves no count reads equal. */
async function readOpenIssueCounts(store: ILocalStore): Promise<[string, number][]> {
  const [issues, statuses] = await Promise.all([
    store.listRows("issues"),
    store.listRows("statuses"),
  ]);
  return [...openIssuesByTeam(issues, statuses)].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

/** Open issues per team id. A team with no entry has none, or the replica has not answered yet. */
export function useOpenIssueCounts(): ReadonlyMap<string, number> {
  const entries = useReplicaSnapshot("web-shell-open-issues", readOpenIssueCounts, [
    "issues",
    "statuses",
  ]);
  return useMemo(() => new Map(entries), [entries]);
}
