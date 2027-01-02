import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { docHref, type DocsSearch, type IssueDocTarget } from "./docs-nav";

/** Moves inside the Docs workspace of `slug` (or of one team): the open doc and the tab live in the URL. */
export function useDocsNavigate(slug: string, teamKey?: string) {
  const navigate = useNavigate();
  return useCallback(
    (search: Partial<DocsSearch>, options?: { replace?: boolean }) => {
      const full: DocsSearch = { doc: search.doc, tab: search.tab ?? "editor" };
      if (teamKey === undefined) {
        return navigate({ to: "/w/$slug/docs", params: { slug }, search: full, ...options });
      }
      return navigate({
        to: "/w/$slug/team/$teamKey/docs",
        params: { slug, teamKey },
        search: full,
        ...options,
      });
    },
    [navigate, slug, teamKey],
  );
}

/** Opens a document linked from an issue, in this tab or in a new browser tab. */
export function useOpenIssueDoc(slug: string) {
  const navigate = useNavigate();
  return useCallback(
    (target: IssueDocTarget, options: { newTab: boolean }) => {
      if (options.newTab) {
        window.open(docHref(slug, target.docId, target.teamKey), "_blank", "noopener,noreferrer");
        return;
      }
      const search = { doc: target.docId, tab: "editor" as const };
      if (target.teamKey !== undefined) {
        void navigate({
          to: "/w/$slug/team/$teamKey/docs",
          params: { slug, teamKey: target.teamKey },
          search,
        });
      } else {
        void navigate({
          to: "/w/$slug/docs",
          params: { slug },
          search,
        });
      }
    },
    [navigate, slug],
  );
}
