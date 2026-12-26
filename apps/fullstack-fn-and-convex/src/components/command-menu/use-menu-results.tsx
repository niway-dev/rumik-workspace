import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useMemo } from "react";
import { useDocSearch, useRecentDocs, useRecentIssues } from "@rumik/sync-react";
import {
  areaOfWebPath,
  StatusGlyph,
  UNSYNCED_LABEL,
  type MenuResult,
  type MenuResultGroup,
} from "@rumik/web-ui";

import { useIssueIndex, type SearchResult } from "@/components/issues/issue-search";
import { searchIssues } from "@/lib/issue-search";

/** The most rows one group shows: the menu is a jump list, not a results page. */
export const MENU_GROUP_LIMIT = 6;
/** The most recent docs or issues listed before anything is typed. */
export const MENU_RECENT_LIMIT = 5;

type DocRow = { id: string; title: string; path: string; code?: string; private: boolean };

/**
 * What the command menu lists for the typed text, from what this device already holds, so it
 * answers at once and offline: the docs and the issues that match, the area on screen first. A
 * blank text lists the recent docs in Docs and the recent issues anywhere else. Call it only while
 * the menu is open; it reads the replica.
 */
export function useMenuResults(query: string): MenuResultGroup[] {
  const { slug } = useParams({ from: "/_authenticated/w/$slug" });
  const { pathname } = useLocation();
  const inDocs = areaOfWebPath(pathname) === "docs";
  const navigate = useNavigate();
  // Opening an issue keeps the layout the member is on (a list stays a list, a calendar a calendar).
  const { layout: current } = useSearch({ strict: false }) as {
    layout?: "board" | "list" | "calendar";
  };
  const layout = current === "list" || current === "calendar" ? current : "board";
  const index = useIssueIndex();
  const { hits, loading } = useDocSearch(query);
  // A row that Enter runs never belongs to an earlier query.
  const docs = loading ? undefined : hits;
  const recentDocs = useRecentDocs(MENU_RECENT_LIMIT);
  const recentIssues = useRecentIssues(MENU_RECENT_LIMIT);

  return useMemo<MenuResultGroup[]>(() => {
    const docRow = (doc: DocRow): MenuResult => ({
      id: doc.id,
      label: doc.title || "Untitled",
      muted: doc.title === "",
      ...(doc.code === undefined ? {} : { code: doc.code }),
      icon: <FileText size={15} />,
      private: doc.private,
      path: doc.path,
      run: () =>
        void navigate({
          to: "/w/$slug/docs",
          params: { slug },
          search: { doc: doc.id, tab: "editor" },
        }),
    });
    const issueRow = (issue: SearchResult): MenuResult => ({
      id: issue.id,
      label: issue.title,
      code: issue.key ?? UNSYNCED_LABEL,
      ...(issue.status === undefined
        ? {}
        : { icon: <StatusGlyph category={issue.status.category} label={issue.status.name} /> }),
      run: () =>
        void navigate({
          to: "/w/$slug/team/$teamKey/issues",
          params: { slug, teamKey: issue.teamKey },
          search: { layout, peek: issue.token },
        }),
    });

    if (query === "") {
      if (inDocs) {
        return [
          {
            id: "docs",
            label: "Recent docs",
            pending: recentDocs === undefined,
            rows: (recentDocs ?? []).map(docRow),
          },
        ];
      }
      const byId = new Map((index ?? []).map((issue) => [issue.id, issue]));
      const recent = (recentIssues ?? []).flatMap((row) => byId.get(row.id) ?? []);
      return [
        {
          id: "issues",
          label: "Recent issues",
          pending: index === undefined || recentIssues === undefined,
          rows: recent.map(issueRow),
        },
      ];
    }

    const docGroup: MenuResultGroup = {
      id: "docs",
      label: "Docs",
      pending: loading,
      rows: (docs ?? []).slice(0, MENU_GROUP_LIMIT).map((hit) =>
        docRow({
          id: hit.id,
          title: hit.title,
          path: hit.path,
          ...(hit.matchedByKey ? { code: hit.key } : {}),
          private: hit.scopeKey.startsWith("user:"),
        }),
      ),
    };
    const issueGroup: MenuResultGroup = {
      id: "issues",
      label: "Issues",
      pending: index === undefined,
      rows: searchIssues(index ?? [], query)
        .slice(0, MENU_GROUP_LIMIT)
        .map(issueRow),
    };
    return inDocs ? [docGroup, issueGroup] : [issueGroup, docGroup];
  }, [query, inDocs, loading, index, docs, recentDocs, recentIssues, navigate, slug, layout]);
}
