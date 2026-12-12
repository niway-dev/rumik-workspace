/**
 * Where a desktop tab is. Pure data: the tab reducer, the persisted state and (from Layer 2) the
 * tab's screen all read it, so it never holds a React or Tauri value.
 *
 * Only the two kinds the desktop can render exist. A later kind (a saved view, a doc) extends this
 * union when it ships; the persisted envelope's `v` is what migrates older state.
 */
export type DesktopLocation =
  | {
      kind: "team-issues";
      teamId: string;
      layout: "list" | "board";
      peekIssueId: string | null;
    }
  | { kind: "settings" };

/**
 * What identifies a place for the entry points that deduplicate (sidebar, search, Settings): an
 * open issue is the issue, a team view is the team, and the layout never matters.
 */
export function dedupKey(location: DesktopLocation): string {
  if (location.kind === "settings") return "settings";
  return location.peekIssueId === null
    ? `team:${location.teamId}`
    : `issue:${location.peekIssueId}`;
}

/**
 * What a pinned tab is pinned to: its team (or Settings). A pinned tab may change layout and peek
 * inside its root; any other place opens a different tab.
 */
export function rootKey(location: DesktopLocation): string {
  return location.kind === "settings" ? "settings" : `team:${location.teamId}`;
}

export function sameLocation(a: DesktopLocation, b: DesktopLocation): boolean {
  if (a.kind === "settings" || b.kind === "settings") return a.kind === b.kind;
  return a.teamId === b.teamId && a.layout === b.layout && a.peekIssueId === b.peekIssueId;
}

/** Reads one location out of untrusted JSON; rebuilds it so unknown fields never survive. */
export function parseLocation(value: unknown): DesktopLocation | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "settings") return { kind: "settings" };
  if (record.kind !== "team-issues") return null;
  const { teamId, layout, peekIssueId } = record;
  if (typeof teamId !== "string" || teamId === "") return null;
  if (layout !== "list" && layout !== "board") return null;
  if (peekIssueId !== null && typeof peekIssueId !== "string") return null;
  return { kind: "team-issues", teamId, layout, peekIssueId };
}
