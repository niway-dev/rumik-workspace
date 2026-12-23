import { useMemo } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "@rumik/sync-react";
import { countOpen, lookups } from "./replica-view";

/** `[teamId, open issues]` sorted by team: plain data, so an edit that moves no count reads equal. */
async function readOpenIssueCounts(store: ILocalStore): Promise<[string, number][]> {
  const [issues, statuses] = await Promise.all([
    store.listRows("issues"),
    store.listRows("statuses"),
  ]);
  const { statusesById } = lookups({ statuses, labels: [], members: [] });
  const byScope = new Map<string, LocalRow[]>();
  for (const row of issues) {
    const rows = byScope.get(row.scopeKey);
    if (rows === undefined) byScope.set(row.scopeKey, [row]);
    else rows.push(row);
  }
  return [...byScope]
    .flatMap(([scopeKey, rows]): [string, number][] =>
      scopeKey.startsWith("team:")
        ? [[scopeKey.slice("team:".length), countOpen(rows, statusesById)]]
        : [],
    )
    .sort(([left], [right]) => left.localeCompare(right));
}

/** Open issues per team id. A team with no entry has none, or the replica has not answered yet. */
export function useOpenIssueCounts(): ReadonlyMap<string, number> {
  const entries = useReplicaSnapshot("desktop-shell-open-issues", readOpenIssueCounts, [
    "issues",
    "statuses",
  ]);
  return useMemo(() => new Map(entries), [entries]);
}
