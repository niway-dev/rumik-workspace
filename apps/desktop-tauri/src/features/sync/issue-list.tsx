import { useEffect, useState } from "react";
import type { LocalRow } from "@rumik/domain/repositories";
import { issueKeyOf, useReplicaRows, useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { TextField } from "@/ui/text-field";
import styles from "./issue-list.module.css";

const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const isLive = (row: LocalRow): boolean => row.data.archivedAt === undefined;

function syncText(status: ReturnType<typeof useSyncStatus>): string {
  const pending = status.pending > 0 ? ` · ${status.pending} pending` : "";
  if (status.state === "offline") return `Offline${pending}`;
  if (status.state === "syncing") return `Syncing…${pending}`;
  if (status.state === "error") return `Sync error (${status.errorCode ?? "unknown"})${pending}`;
  return `Synced${pending}`;
}

/**
 * A plain list of the workspace's issues from the local replica, grouped by team, with the
 * replica's full-text search. It reads only the replica, so it works offline; the v5 restyle is
 * a later change.
 */
export function IssueList() {
  const { store } = useSyncEngine();
  const status = useSyncStatus();
  const issues = useReplicaRows("issues");
  const teams = useReplicaRows("teams");
  const statuses = useReplicaRows("statuses");
  const workspaces = useReplicaRows("workspaces");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<LocalRow[] | null>(null);

  // Search again after each sync: a team lost on the server must vanish from the results too.
  useEffect(() => {
    const needle = query.trim();
    if (needle === "") {
      setFound(null);
      return;
    }
    let current = true;
    void store.searchIssues(needle).then((rows) => {
      if (current) setFound(rows);
    });
    return () => {
      current = false;
    };
  }, [store, query, issues]);

  const workspace = workspaces?.[0] ?? null;
  const teamName = new Map((teams ?? []).map((team) => [team.id, text(team.data.name, team.id)]));
  const statusName = new Map((statuses ?? []).map((row) => [row.id, text(row.data.name, "")]));

  const groups = new Map<string, LocalRow[]>();
  for (const row of (found ?? issues ?? []).filter(isLive)) {
    const teamId = text(row.data.teamId);
    groups.set(teamId, [...(groups.get(teamId) ?? []), row]);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) =>
    (teamName.get(a) ?? a).localeCompare(teamName.get(b) ?? b),
  );

  return (
    <section className={styles.list}>
      <div className={styles.toolbar}>
        <TextField
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search issues"
          aria-label="Search issues"
        />
        <span className={styles.sync}>{syncText(status)}</span>
      </div>
      {issues === undefined ? (
        <p className={styles.empty}>Loading…</p>
      ) : ordered.length === 0 ? (
        <p className={styles.empty}>{query.trim() === "" ? "No issues yet." : "No matches."}</p>
      ) : (
        ordered.map(([teamId, rows]) => (
          <div key={teamId}>
            <h3 className={styles.team}>{teamName.get(teamId) ?? "Other issues"}</h3>
            <ul className={styles.rows}>
              {rows.map((row) => (
                <li key={row.id} className={styles.row}>
                  <span className={styles.key}>{issueKeyOf(row, workspace) ?? "DRAFT"}</span>
                  <span className={styles.title}>{text(row.data.title, "Untitled")}</span>
                  <span className={styles.status}>
                    {statusName.get(text(row.data.statusId)) ?? ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
