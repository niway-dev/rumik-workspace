import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useMemo } from "react";
import { useDocSearch } from "@rumik/sync-react";
import { StatusGlyph, type MenuResultGroup } from "@rumik/web-ui";

import { useIssueSearch } from "@/components/issues/issue-search";

/** The most rows one group shows: the menu is a jump list, not a results page. */
export const MENU_GROUP_LIMIT = 6;

/**
 * What the command menu lists for the typed text: the issues (identifier or title) and the docs
 * (title) this device already holds, so it answers at once and offline. Call it only while the
 * menu is open; it reads the replica. A blank text finds nothing.
 */
export function useMenuResults(query: string): MenuResultGroup[] {
  const { slug } = useParams({ from: "/_authenticated/w/$slug" });
  const navigate = useNavigate();
  // Opening an issue keeps the layout the member is on (a list stays a list, a calendar a calendar).
  const { layout: current } = useSearch({ strict: false }) as {
    layout?: "board" | "list" | "calendar";
  };
  const layout = current === "list" || current === "calendar" ? current : "board";
  const issues = useIssueSearch(query);
  const { hits, loading } = useDocSearch(query);
  // A row that Enter runs never belongs to an earlier query.
  const docs = loading ? undefined : hits;

  return useMemo<MenuResultGroup[]>(
    () => [
      {
        id: "issues",
        label: "Issues",
        rows: issues.slice(0, MENU_GROUP_LIMIT).map((issue) => ({
          id: issue.id,
          label: issue.title,
          code: issue.key ?? "DRAFT",
          ...(issue.status === undefined
            ? {}
            : {
                icon: <StatusGlyph category={issue.status.category} label={issue.status.name} />,
              }),
          meta: issue.projectName ?? issue.teamKey,
          run: () =>
            void navigate({
              to: "/w/$slug/team/$teamKey/issues",
              params: { slug, teamKey: issue.teamKey },
              search: { layout, peek: issue.token },
            }),
        })),
      },
      {
        id: "docs",
        label: "Docs",
        pending: loading,
        rows: (docs ?? []).slice(0, MENU_GROUP_LIMIT).map((doc) => ({
          id: doc.id,
          label: doc.title || "Untitled",
          code: doc.key,
          icon: <FileText size={14} />,
          run: () =>
            void navigate({
              to: "/w/$slug/docs",
              params: { slug },
              search: { doc: doc.id, tab: "editor" },
            }),
        })),
      },
    ],
    [issues, docs, loading, navigate, slug, layout],
  );
}
