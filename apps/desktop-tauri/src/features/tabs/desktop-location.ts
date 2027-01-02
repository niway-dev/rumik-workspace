import { isSettingsPageId, isTeamSettingsPageId, type SettingsPageId } from "@rumik/web-ui";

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
      layout: "list" | "board" | "calendar";
      peekIssueId: string | null;
      /**
       * The view the screen opens: a team-screen preset id or a saved view's id. Absent means All
       * issues; an id that no longer resolves opens All issues too, so a stale tab never breaks.
       */
      view?: string;
    }
  /**
   * Settings: one place with pages. `page` absent is Preferences when opened fresh; `teamId` goes
   * with a team page and with nothing else.
   */
  | { kind: "settings"; page?: SettingsPageId; teamId?: string }
  /** The Issues area for a member with no teams: its canvas shows the next steps, no team tab. */
  | { kind: "issues-empty" }
  /** Inbox: the member's notifications. One place per window, so it holds no fields. */
  | { kind: "inbox" }
  /**
   * Home: the member's plate across teams, and where a new tab and a first launch open. `filter`
   * is the panel's Assigned to me / Created by me list; absent is the running sprints list.
   */
  | { kind: "home"; filter?: "assigned" | "created"; peekIssueId?: string }
  /** Today (with tomorrow) or This week: the viewer's own issues across teams. */
  | { kind: "my-day"; view: "today" | "this-week" }
  /**
   * Docs: the Docs Explorer beside one doc's editor or the Knowledge bank table. `teamId` scopes
   * the explorer to one team (a team's Docs); without it this is Workspace Docs.
   */
  | { kind: "docs"; docId: string | null; tab: "editor" | "table"; teamId?: string }
  /** Quick Notes: the member's own notes beside one note's editor (`noteId` null: none open). */
  | { kind: "notes"; noteId: string | null }
  /** The Workspace page: what a workspace is, who is in it, its teams and what each role can do. */
  | { kind: "workspace" }
  /** A team's overview page. A different place from the team's issues, which is `team-issues`. */
  | { kind: "team"; teamId: string }
  /** A team's sprints: create, edit, close and archive them. */
  | { kind: "sprints"; teamId: string }
  /** Calendar: every team's sprints on shared dates. One place per window, so it holds no fields. */
  | { kind: "calendar" }
  /** Trash: the deleted and archived issues and docs. One place per window, so it holds no fields. */
  | { kind: "trash" };

/**
 * What identifies a place for the entry points that deduplicate (sidebar, search, Settings): an
 * open issue is the issue, a team screen is the team and its view, and the layout never matters.
 * Two tabs on different views of one team are different places.
 */
export function dedupKey(location: DesktopLocation): string {
  if (location.kind === "settings") return "settings";
  if (location.kind === "issues-empty") return "issues-empty";
  if (location.kind === "inbox") return "inbox";
  if (location.kind === "home")
    return location.filter === undefined ? "home" : `home:${location.filter}`;
  if (location.kind === "calendar") return "calendar";
  if (location.kind === "trash") return "trash";
  if (location.kind === "workspace") return "workspace";
  if (location.kind === "team") return `overview:${location.teamId}`;
  if (location.kind === "sprints") return `sprints:${location.teamId}`;
  if (location.kind === "my-day") return `my-day:${location.view}`;
  if (location.kind === "notes")
    return location.noteId === null ? "notes" : `note:${location.noteId}`;
  if (location.kind === "docs") {
    return location.tab === "table" || location.docId === null
      ? location.teamId === undefined
        ? `docs:${location.tab}`
        : `docs:${location.teamId}:${location.tab}`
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
  if (location.kind === "issues-empty") return "issues-empty";
  if (location.kind === "inbox") return "inbox";
  if (location.kind === "home") return "home";
  if (location.kind === "calendar") return "calendar";
  if (location.kind === "trash") return "trash";
  if (location.kind === "workspace") return "workspace";
  if (location.kind === "team") return `overview:${location.teamId}`;
  if (location.kind === "sprints") return `sprints:${location.teamId}`;
  if (location.kind === "my-day") return `my-day:${location.view}`;
  if (location.kind === "docs") return "docs";
  if (location.kind === "notes") return "notes";
  return `team:${location.teamId}`;
}

export function sameLocation(a: DesktopLocation, b: DesktopLocation): boolean {
  if (a.kind === "settings" || b.kind === "settings") {
    return (
      a.kind === "settings" &&
      b.kind === "settings" &&
      (a.page ?? "preferences") === (b.page ?? "preferences") &&
      a.teamId === b.teamId
    );
  }
  if (a.kind === "issues-empty" || b.kind === "issues-empty") return a.kind === b.kind;
  if (a.kind === "inbox" || b.kind === "inbox") return a.kind === "inbox" && b.kind === "inbox";
  if (a.kind === "home" || b.kind === "home") {
    return (
      a.kind === "home" &&
      b.kind === "home" &&
      a.filter === b.filter &&
      (a.peekIssueId ?? null) === (b.peekIssueId ?? null)
    );
  }
  if (a.kind === "calendar" || b.kind === "calendar") return a.kind === b.kind;
  if (a.kind === "trash" || b.kind === "trash") return a.kind === b.kind;
  if (a.kind === "workspace" || b.kind === "workspace") return a.kind === b.kind;
  if (a.kind === "sprints" || b.kind === "sprints") {
    return a.kind === "sprints" && b.kind === "sprints" && a.teamId === b.teamId;
  }
  if (a.kind === "team") return b.kind === "team" && a.teamId === b.teamId;
  if (b.kind === "team") return false;
  if (a.kind === "my-day") return b.kind === "my-day" && a.view === b.view;
  if (b.kind === "my-day") return false;
  if (a.kind === "notes" || b.kind === "notes") {
    return a.kind === "notes" && b.kind === "notes" && a.noteId === b.noteId;
  }
  if (a.kind === "docs" || b.kind === "docs") {
    return (
      a.kind === "docs" &&
      b.kind === "docs" &&
      a.docId === b.docId &&
      a.tab === b.tab &&
      a.teamId === b.teamId
    );
  }
  return (
    a.teamId === b.teamId &&
    a.layout === b.layout &&
    a.peekIssueId === b.peekIssueId &&
    a.view === b.view
  );
}

/** An unknown page, or a team page without a usable team, is dropped, not the tab. */
function parseSettings(page: unknown, teamId: unknown): DesktopLocation {
  if (typeof page !== "string" || !isSettingsPageId(page)) return { kind: "settings" };
  if (!isTeamSettingsPageId(page)) return { kind: "settings", page };
  return typeof teamId === "string" && teamId !== ""
    ? { kind: "settings", page, teamId }
    : { kind: "settings" };
}

/** Reads one location out of untrusted JSON; rebuilds it so unknown fields never survive. */
export function parseLocation(value: unknown): DesktopLocation | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "settings") return parseSettings(record.page, record.teamId);
  if (record.kind === "issues-empty") return { kind: "issues-empty" };
  if (record.kind === "inbox") return { kind: "inbox" };
  if (record.kind === "home") {
    // An older envelope has no `filter` or `peekIssueId`: it loads as the plain Home.
    const peekIssueId =
      typeof record.peekIssueId === "string" && record.peekIssueId !== ""
        ? record.peekIssueId
        : undefined;
    return {
      kind: "home",
      ...(record.filter === "assigned" || record.filter === "created"
        ? { filter: record.filter }
        : {}),
      ...(peekIssueId === undefined ? {} : { peekIssueId }),
    };
  }
  if (record.kind === "calendar") return { kind: "calendar" };
  if (record.kind === "trash") return { kind: "trash" };
  if (record.kind === "workspace") return { kind: "workspace" };
  if (record.kind === "team") {
    return typeof record.teamId === "string" && record.teamId !== ""
      ? { kind: "team", teamId: record.teamId }
      : null;
  }
  if (record.kind === "sprints") {
    return typeof record.teamId === "string" && record.teamId !== ""
      ? { kind: "sprints", teamId: record.teamId }
      : null;
  }
  if (record.kind === "my-day") {
    return record.view === "today" || record.view === "this-week"
      ? { kind: "my-day", view: record.view }
      : null;
  }
  if (record.kind === "notes") {
    const { noteId } = record;
    if (noteId !== null && (typeof noteId !== "string" || noteId === "")) return null;
    return { kind: "notes", noteId };
  }
  if (record.kind === "docs") {
    const { docId, tab, teamId } = record;
    if (tab !== "editor" && tab !== "table") return null;
    if (docId !== null && (typeof docId !== "string" || docId === "")) return null;
    // A teamId that is not a non-empty string is dropped, not the tab: it opens Workspace Docs.
    return {
      kind: "docs",
      docId,
      tab,
      ...(typeof teamId === "string" && teamId !== "" ? { teamId } : {}),
    };
  }
  if (record.kind !== "team-issues") return null;
  const { teamId, layout, peekIssueId, view } = record;
  if (typeof teamId !== "string" || teamId === "") return null;
  if (layout !== "list" && layout !== "board" && layout !== "calendar") return null;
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
