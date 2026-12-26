import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";
import { useDocSearch, useRecentDocs, useRecentIssues, useReplicaRows } from "@rumik/sync-react";
import type { LocalRow } from "@rumik/domain/repositories";
import { StatusGlyph, useUiCopy, type MenuResult, type MenuResultGroup } from "@rumik/web-ui";
import { areaOfLocation } from "@/features/nav/desktop-nav";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import { useCurrentIssueSearch } from "./issue-search";
import { isLive, lookups, toItemView } from "./replica-view";

/** The v7 file glyph (the desktop app carries no icon library). */
const DOC_GLYPH = (
  <svg
    width={15}
    height={15}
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
/** The most recent docs or issues listed before anything is typed. */
export const MENU_RECENT_LIMIT = 5;

type DocRow = { id: string; title: string; path: string; code?: string; private: boolean };

/**
 * What the command menu lists for the typed text, from the replica, so it answers offline: the
 * docs and the issues that match, the area of the active tab first. A blank text lists the recent
 * docs in Docs and the recent issues anywhere else. Call it only while the menu is open. Choosing
 * a row goes to it like a sidebar click: it moves the active tab there.
 */
export function useDesktopMenuResults(query: string): MenuResultGroup[] {
  const t = useTranslations("shellNav");
  const tIssues = useTranslations("issuesScreen");
  const tComments = useTranslations("comments");
  const tSidebar = useTranslations("sidebar");
  const { unsynced } = useUiCopy().issues.card;
  const { active, dispatch } = useDesktopTabs();
  const inDocs = areaOfLocation(active?.location ?? null) === "docs";
  const found = useCurrentIssueSearch(query);
  const { hits, loading } = useDocSearch(query);
  // A row that Enter runs never belongs to an earlier query.
  const docs = loading ? undefined : hits;
  const recentDocs = useRecentDocs(MENU_RECENT_LIMIT);
  const recentIssues = useRecentIssues(MENU_RECENT_LIMIT);
  const workspaces = useReplicaRows("workspaces");
  const statuses = useReplicaRows("statuses");

  return useMemo<MenuResultGroup[]>(() => {
    const ctx = lookups({
      statuses: statuses ?? [],
      labels: [],
      members: [],
      projects: [],
      words: {
        unknownStatus: tIssues("unknownStatus"),
        formerMember: tComments("formerMember"),
      },
    });
    const workspace = workspaces?.[0] ?? null;
    const docRow = (doc: DocRow): MenuResult => ({
      id: doc.id,
      label: doc.title || t("untitled"),
      muted: doc.title === "",
      ...(doc.code === undefined ? {} : { code: doc.code }),
      icon: DOC_GLYPH,
      private: doc.private,
      path: doc.path,
      run: () =>
        dispatch({
          type: "go",
          location: { kind: "docs", docId: doc.id, tab: "editor" },
          id: createTabId(),
        }),
    });
    const issueRow = (row: LocalRow): MenuResult => {
      const item = toItemView(row, workspace, ctx);
      return {
        id: item.id,
        label: item.title,
        code: item.issueKey ?? unsynced,
        icon: <StatusGlyph category={item.statusCategory} label={item.statusName} />,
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
    };

    if (query === "") {
      return inDocs
        ? [
            {
              id: "docs",
              label: t("recentDocs"),
              pending: recentDocs === undefined,
              rows: (recentDocs ?? []).map(docRow),
            },
          ]
        : [
            {
              id: "issues",
              label: t("recentIssues"),
              pending: recentIssues === undefined,
              rows: (recentIssues ?? []).map(issueRow),
            },
          ];
    }

    const docGroup: MenuResultGroup = {
      id: "docs",
      label: tSidebar("docs"),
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
      label: tSidebar("issues"),
      pending: found === null,
      rows: (found ?? []).filter(isLive).slice(0, MENU_GROUP_LIMIT).map(issueRow),
    };
    return inDocs ? [docGroup, issueGroup] : [issueGroup, docGroup];
  }, [
    query,
    inDocs,
    loading,
    found,
    docs,
    recentDocs,
    recentIssues,
    workspaces,
    statuses,
    dispatch,
    t,
    tSidebar,
    unsynced,
  ]);
}
