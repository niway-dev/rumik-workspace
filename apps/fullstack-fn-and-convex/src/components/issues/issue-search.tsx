import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import { useReplicaRows } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { StatusGlyph, UNSYNCED_LABEL } from "@rumik/web-ui";

import { searchIssues } from "@/lib/issue-search";
import { isLive, toIssueLike, toProjectRow, toStatusRow } from "@/lib/replica-issues";
import type { StatusRow } from "@/lib/issue-board";

export type SearchResult = {
  id: string;
  /** `null` while the server has not numbered the issue. */
  key: string | null;
  title: string;
  updatedAt: number;
  teamId: string;
  teamKey: string;
  status: Pick<StatusRow, "name" | "category"> | undefined;
  /** The issue's project, when it has one this device holds. */
  projectName: string | undefined;
  /** What `?peek=` takes: the key, or the id while there is no key. */
  token: string;
};

const styles = stylex.create({
  list: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: "14px 16px 92px",
  },
  item: { listStyle: "none" },
  result: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    height: "38px",
    paddingInline: "12px",
    textAlign: "left",
    width: "100%",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption, minWidth: "64px" },
  title: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  team: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  empty: { color: v5.ink2, fontSize: typeScale.ui, padding: "20px 16px" },
});

/**
 * The issues of every warm scope on this device, ready to search: what the member can read
 * offline. Archived issues are left out. `undefined` until the replica has answered.
 */
export function useIssueIndex(): SearchResult[] | undefined {
  const issueRows = useReplicaRows("issues");
  const teamRows = useReplicaRows("teams");
  const statusRows = useReplicaRows("statuses");
  const workspaceRows = useReplicaRows("workspaces");
  const projectRows = useReplicaRows("projects");

  return useMemo<SearchResult[] | undefined>(() => {
    if (issueRows === undefined) return undefined;
    const workspace = workspaceRows?.[0];
    const teamKeys = new Map((teamRows ?? []).map((row) => [row.id, String(row.data.key ?? "")]));
    const statuses = new Map((statusRows ?? []).map((row) => [row.id, toStatusRow(row)]));
    const projects = new Map(
      (projectRows ?? []).filter(isLive).map((row) => [row.id, toProjectRow(row).name]),
    );
    return issueRows.filter(isLive).map((row) => {
      const issue = toIssueLike(row, workspace);
      return {
        id: issue.id,
        key: issue.key,
        title: issue.title,
        updatedAt: typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0,
        teamId: issue.teamId,
        teamKey: teamKeys.get(issue.teamId) ?? "",
        status: statuses.get(issue.statusId),
        projectName: issue.projectId === undefined ? undefined : projects.get(issue.projectId),
        token: issue.key ?? issue.id,
      };
    });
  }, [issueRows, teamRows, statusRows, workspaceRows, projectRows]);
}

/** The issues of `useIssueIndex` that match `query`. */
export function useIssueSearch(query: string): SearchResult[] {
  const index = useIssueIndex();
  return useMemo(() => searchIssues(index ?? [], query), [index, query]);
}

export function SearchResults({
  results,
  onOpen,
}: {
  results: SearchResult[];
  onOpen(result: SearchResult): void;
}) {
  if (results.length === 0) return <p {...stylex.props(styles.empty)}>No issues match.</p>;
  return (
    <ul aria-label="Search results" {...stylex.props(styles.list)}>
      {results.map((result) => (
        <li key={result.id} {...stylex.props(styles.item)}>
          <button type="button" onClick={() => onOpen(result)} {...stylex.props(styles.result)}>
            <span {...stylex.props(styles.key)}>{result.key ?? UNSYNCED_LABEL}</span>
            {result.status === undefined ? null : (
              <StatusGlyph category={result.status.category} label={result.status.name} />
            )}
            <span {...stylex.props(styles.title)}>{result.title}</span>
            <span {...stylex.props(styles.team)}>{result.teamKey}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
