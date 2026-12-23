import { useMemo } from "react";
import { useDocSearch, useReplicaRows } from "@rumik/sync-react";
import { StatusGlyph, type MenuResultGroup } from "@rumik/web-ui";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import { useCurrentIssueSearch } from "./issue-search";
import { isLive, lookups, toItemView } from "./replica-view";

/** The v7 file glyph (the desktop app carries no icon library). */
const DOC_GLYPH = (
  <svg
    width={14}
    height={14}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M4 2h5l3 3v9H4z M9 2v3h3" />
  </svg>
);

/** The most rows one group shows: the menu is a jump list, not a results page. */
export const MENU_GROUP_LIMIT = 6;

/**
 * What the command menu lists for the typed text: the issues (identifier or title) and the docs
 * (title) in the replica, so it answers offline. Call it only while the menu is open. Choosing a
 * row goes to it like a sidebar click: it moves the active tab there.
 */
export function useDesktopMenuResults(query: string): MenuResultGroup[] {
  const { dispatch } = useDesktopTabs();
  const found = useCurrentIssueSearch(query);
  const { hits, loading } = useDocSearch(query);
  // A row that Enter runs never belongs to an earlier query.
  const docs = loading ? undefined : hits;
  const workspaces = useReplicaRows("workspaces");
  const statuses = useReplicaRows("statuses");
  const projects = useReplicaRows("projects");

  return useMemo<MenuResultGroup[]>(() => {
    const ctx = lookups({
      statuses: statuses ?? [],
      labels: [],
      members: [],
      projects: projects ?? [],
    });
    const workspace = workspaces?.[0] ?? null;
    return [
      {
        id: "issues",
        label: "Issues",
        pending: query.trim() !== "" && found === null,
        rows: (found ?? [])
          .filter(isLive)
          .slice(0, MENU_GROUP_LIMIT)
          .map((row) => {
            const item = toItemView(row, workspace, ctx);
            return {
              id: item.id,
              label: item.title,
              code: item.issueKey ?? "DRAFT",
              icon: <StatusGlyph category={item.statusCategory} label={item.statusName} />,
              ...(item.projectName === null ? {} : { meta: item.projectName }),
              run: () =>
                dispatch({
                  type: "go",
                  location: {
                    kind: "team-issues",
                    teamId: item.teamId,
                    layout: "list",
                    peekIssueId: item.id,
                  },
                  id: createTabId(),
                }),
            };
          }),
      },
      {
        id: "docs",
        label: "Docs",
        pending: loading,
        rows: (docs ?? []).slice(0, MENU_GROUP_LIMIT).map((doc) => ({
          id: doc.id,
          label: doc.title || "Untitled",
          code: doc.key,
          icon: DOC_GLYPH,
          run: () =>
            dispatch({
              type: "go",
              location: { kind: "docs", docId: doc.id, tab: "editor" },
              id: createTabId(),
            }),
        })),
      },
    ];
  }, [query, found, docs, loading, workspaces, statuses, projects, dispatch]);
}
