// The URL of the Docs workspace: `/w/<slug>/docs` (Workspace Docs) and
// `/w/<slug>/team/<key>/docs` (one team's Docs), both with `?doc=<docId>&tab=editor|table`.
export type DocsTabName = "editor" | "table";

export type DocsSearch = { doc: string | undefined; tab: DocsTabName };

export type IssueDocTarget = { docId: string; teamKey?: string };

export function parseDocsSearch(search: Record<string, unknown>): DocsSearch {
  return {
    doc: typeof search.doc === "string" && search.doc !== "" ? search.doc : undefined,
    tab: search.tab === "table" ? "table" : "editor",
  };
}

/** The docs path of a workspace or, with a team key, of one team. */
export function docsPath(slug: string, teamKey?: string): string {
  return teamKey === undefined ? `/w/${slug}/docs` : `/w/${slug}/team/${teamKey}/docs`;
}

/** The in-app URL of one doc's editor, in the workspace or a team's docs. */
export function docHref(slug: string, docId: string, teamKey?: string): string {
  return `${docsPath(slug, teamKey)}?doc=${encodeURIComponent(docId)}&tab=editor`;
}

/** The docs page a pathname belongs to, or `null` when it is not a Docs page. */
export function docsLocationOf(pathname: string, slug: string): { teamKey?: string } | null {
  if (pathname === docsPath(slug) || pathname === `${docsPath(slug)}/`) return {};
  const match = new RegExp(
    `^/w/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/team/([^/]+)/docs/?$`,
  ).exec(pathname);
  return match === null ? null : { teamKey: decodeURIComponent(match[1] ?? "") };
}
