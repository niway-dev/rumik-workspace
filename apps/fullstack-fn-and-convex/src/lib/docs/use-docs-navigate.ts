import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import type { DocsSearch } from "./docs-nav";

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
