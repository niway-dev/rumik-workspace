import type { HomePin } from "@rumik/sync-react";
import { areaOfDesktopKind, type AreaId, type PanelTarget } from "@rumik/web-ui";
import type { DesktopLocation } from "@/features/tabs/desktop-location";

/**
 * The desktop's side of the rail + panel navigation, as pure functions: which area a tab is in,
 * where each rail area leads, and which panel row a tab lights up. The shell only feeds these and
 * renders the result. The area is always derived from the active tab's location, never stored, so
 * a tab switch, Back and Forward and a restored session cannot disagree with the rail.
 */

/** The areas the desktop rail lists. */
export const DESKTOP_RAIL_AREAS: readonly AreaId[] = [
  "home",
  "inbox",
  "issues",
  "docs",
  "notes",
  "calendar",
];

/** The area a location is in. A kind the matrix has no row for reads as Home, never blank. */
export function areaOfLocation(location: DesktopLocation | null): AreaId {
  return location === null ? "home" : (areaOfDesktopKind(location.kind) ?? "home");
}

export type AreaContext = {
  /** The place on screen (the active tab). */
  location: DesktopLocation | null;
  /** The member's teams in panel order (the replica's warm teams). */
  teamIds: readonly string[];
  /** The member's pins as the panel lists them; a `pin` row looks its destination up here. */
  pins?: readonly HomePin[];
};

/** The team a location belongs to, if any. */
export function teamIdOf(location: DesktopLocation | null): string | null {
  if (location === null) return null;
  return location.kind === "team-issues" || location.kind === "team" || location.kind === "sprints"
    ? location.teamId
    : null;
}

/**
 * Where a rail area (or its `G` chord) goes: the place the old sidebar's row went. Issues keeps the
 * team on screen, else the first team (the layout carries over from a team screen); with no team on
 * screen and no teams in the panel it lands on the dedicated `issues-empty` place.
 */
export function areaPlace(area: AreaId, context: AreaContext): DesktopLocation | null {
  const { location } = context;
  switch (area) {
    case "home":
      return { kind: "home" };
    case "inbox":
      return { kind: "inbox" };
    case "issues": {
      const teamId = teamIdOf(location) ?? context.teamIds[0];
      if (teamId === undefined) return { kind: "issues-empty" };
      return {
        kind: "team-issues",
        teamId,
        layout: location?.kind === "team-issues" ? location.layout : "list",
        peekIssueId: null,
      };
    }
    case "docs":
      return { kind: "docs", docId: null, tab: "editor" };
    case "notes":
      return { kind: "notes", noteId: null };
    case "settings":
      return { kind: "settings" };
    case "calendar":
      return { kind: "calendar" };
  }
}

/**
 * The place on screen in the panel's app-neutral terms, so the matching row is selected. `null`
 * where no row stands for it. The Calendar has one place, so its sprint row is the shell's own
 * selection (`calendarSprintId`): without one, no row is selected.
 */
export function panelTargetOfLocation(
  location: DesktopLocation | null,
  calendarSprintId: string | null = null,
): PanelTarget | null {
  if (location === null) return null;
  switch (location.kind) {
    case "issues-empty":
      return null;
    case "home":
      return location.filter === undefined
        ? { kind: "home" }
        : { kind: "filter", filter: location.filter };
    case "my-day":
      return { kind: location.view === "today" ? "today" : "this-week" };
    case "inbox":
      return { kind: "inbox" };
    case "notes":
      return { kind: "notes" };
    case "docs":
      return location.teamId === undefined
        ? { kind: "workspace-docs" }
        : { kind: "team-docs", teamId: location.teamId };
    case "team-issues":
      // A named view (a preset or a saved one) is the Views row; All issues is the Issues row.
      return location.view !== undefined && location.view !== "all-issues"
        ? { kind: "team-views", teamId: location.teamId }
        : { kind: "team-issues", teamId: location.teamId };
    case "sprints":
      return { kind: "team-sprints", teamId: location.teamId };
    case "settings":
      return { kind: "settings" };
    case "workspace":
      return { kind: "workspace" };
    case "team":
      return { kind: "team", teamId: location.teamId };
    case "calendar":
      return calendarSprintId === null
        ? null
        : { kind: "calendar-sprint", sprintId: calendarSprintId };
    case "trash":
      return { kind: "trash" };
  }
}

/** The view the panel's Views row opens: the one every member has. */
export const VIEWS_ROW_PRESET = "my-active-work";

/**
 * Where a pin leads. A team, a team preset and a team's saved view open that team's issues (a
 * preset or view as the screen's `view`); a private view opens in the first team its filters name
 * that the member has, else in the first team when the filters name none, since then it applies to
 * every team. The personal presets open their own screens: Today, This week, and "My active
 * work" as Home's Assigned to me. `null` when the pin needs a team the member has none of.
 */
export function placeOfPin(pin: HomePin, context: AreaContext): DesktopLocation | null {
  const { location } = context;
  const pinned = pin.teamIds.length > 0;
  const teamId = pinned
    ? pin.teamIds.find((id) => context.teamIds.includes(id))
    : context.teamIds[0];
  const issues = (view?: string): DesktopLocation | null =>
    teamId === undefined
      ? null
      : {
          kind: "team-issues",
          teamId,
          layout: location?.kind === "team-issues" ? location.layout : "list",
          peekIssueId: null,
          ...(view === undefined ? {} : { view }),
        };
  const { ref } = pin;
  if (ref.kind === "team") return issues();
  if (ref.kind === "view") return issues(ref.id);
  if (pinned) return issues(ref.id);
  switch (ref.id) {
    case "today":
      return { kind: "my-day", view: "today" };
    case "this-week":
      return { kind: "my-day", view: "this-week" };
    default:
      return { kind: "home", filter: "assigned" };
  }
}

/**
 * Where a panel row leads on the desktop, or `null` for a row that is not a place here (the admin
 * pages are web only).
 */
export function placeOfPanelTarget(
  target: PanelTarget,
  context: AreaContext,
): DesktopLocation | null {
  const { location } = context;
  switch (target.kind) {
    case "home":
      return { kind: "home" };
    case "today":
      return { kind: "my-day", view: "today" };
    case "this-week":
      return { kind: "my-day", view: "this-week" };
    case "inbox":
      return { kind: "inbox" };
    case "trash":
      return { kind: "trash" };
    case "workspace-docs":
      return { kind: "docs", docId: null, tab: "editor" };
    case "team-docs":
      return { kind: "docs", docId: null, tab: "editor", teamId: target.teamId };
    case "notes":
      return { kind: "notes", noteId: null };
    case "team-issues":
      return {
        kind: "team-issues",
        teamId: target.teamId,
        // The layout is the member's, not the team's: it carries over to the next team.
        layout: location?.kind === "team-issues" ? location.layout : "list",
        peekIssueId: null,
      };
    case "team-views":
      return {
        kind: "team-issues",
        teamId: target.teamId,
        layout: location?.kind === "team-issues" ? location.layout : "list",
        peekIssueId: null,
        view: VIEWS_ROW_PRESET,
      };
    case "team-sprints":
      return { kind: "sprints", teamId: target.teamId };
    case "settings":
      return { kind: "settings" };
    case "agents":
      return { kind: "settings", page: "agents" };
    // Workspace and Teams are one page on the desktop, as on the web.
    case "workspace":
    case "teams":
      return { kind: "workspace" };
    case "team":
      return { kind: "team", teamId: target.teamId };
    case "filter":
      return { kind: "home", filter: target.filter };
    case "pin": {
      const pin = context.pins?.find((entry) => entry.id === target.pinId);
      return pin === undefined ? null : placeOfPin(pin, context);
    }
    // The Calendar has no location per sprint: the shell selects the sprint after going there.
    case "calendar-sprint":
      return { kind: "calendar" };
    case "general":
    case "members":
    case "integrations":
    case "usage":
    case "security-log":
      return null;
  }
}
