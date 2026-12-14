/**
 * Where a desktop tab is. Pure data: the tab reducer, the persisted state and (from Layer 2) the
 * tab's screen all read it, so it never holds a React or Tauri value.
 *
 * Only the kinds the desktop can render exist. A later kind (a saved view, a doc) extends this
 * union when it ships; the persisted envelope's `v` is what migrates older state.
 */
export type DesktopLocation =
  | {
      kind: "team-issues";
      teamId: string;
      layout: "list" | "board";
      peekIssueId: string | null;
      /**
       * The view the screen opens: a team-screen preset id or a saved view's id. Absent means All
       * issues; an id that no longer resolves opens All issues too, so a stale tab never breaks.
       */
      view?: string;
    }
  | { kind: "settings" }
  /** Today (with tomorrow) or This week: the viewer's own issues across teams. */
  | { kind: "my-day"; view: "today" | "this-week" }
  /** Workspace Docs: the Docs Explorer beside one doc's editor or the Knowledge bank table. */
  | { kind: "docs"; docId: string | null; tab: "editor" | "table" };

/**
 * What identifies a place for the entry points that deduplicate (sidebar, search, Settings): an
 * open issue is the issue, a team screen is the team and its view, and the layout never matters.
 * Two tabs on different views of one team are different places.
 */
export function dedupKey(location: DesktopLocation): string {
  if (location.kind === "settings") return "settings";
  if (location.kind === "my-day") return `my-day:${location.view}`;
  if (location.kind === "docs") {
    return location.tab === "table" || location.docId === null
      ? `docs:${location.tab}`
      : `doc:${location.docId}`;
  }
  if (location.peekIssueId !== null) return `issue:${location.peekIssueId}`;
  return location.view === undefined
    ? `team:${location.teamId}`
    : `team:${location.teamId}:view:${location.view}`;
}

/**
 * What a pinned tab is pinned to: its team (or Settings). A pinned tab may change layout, peek and
 * view inside its root; any other place opens a different tab.
 */
export function rootKey(location: DesktopLocation): string {
  if (location.kind === "settings") return "settings";
  if (location.kind === "my-day") return `my-day:${location.view}`;
  if (location.kind === "docs") return "docs";
  return `team:${location.teamId}`;
}

export function sameLocation(a: DesktopLocation, b: DesktopLocation): boolean {
  if (a.kind === "settings" || b.kind === "settings") return a.kind === b.kind;
  if (a.kind === "my-day") return b.kind === "my-day" && a.view === b.view;
  if (b.kind === "my-day") return false;
  if (a.kind === "docs" || b.kind === "docs") {
    return a.kind === "docs" && b.kind === "docs" && a.docId === b.docId && a.tab === b.tab;
  }
  return (
    a.teamId === b.teamId &&
    a.layout === b.layout &&
    a.peekIssueId === b.peekIssueId &&
    a.view === b.view
  );
}

/** Reads one location out of untrusted JSON; rebuilds it so unknown fields never survive. */
export function parseLocation(value: unknown): DesktopLocation | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "settings") return { kind: "settings" };
  if (record.kind === "my-day") {
    return record.view === "today" || record.view === "this-week"
      ? { kind: "my-day", view: record.view }
      : null;
  }
  if (record.kind === "docs") {
    const { docId, tab } = record;
    if (tab !== "editor" && tab !== "table") return null;
    if (docId !== null && (typeof docId !== "string" || docId === "")) return null;
    return { kind: "docs", docId, tab };
  }
  if (record.kind !== "team-issues") return null;
  const { teamId, layout, peekIssueId, view } = record;
  if (typeof teamId !== "string" || teamId === "") return null;
  if (layout !== "list" && layout !== "board") return null;
  if (peekIssueId !== null && typeof peekIssueId !== "string") return null;
  // A view that is not a non-empty string is dropped, not the tab: it opens All issues.
  return {
    kind: "team-issues",
    teamId,
    layout,
    peekIssueId,
    ...(typeof view === "string" && view !== "" ? { view } : {}),
  };
}
