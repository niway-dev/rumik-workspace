import type { AreaId, PanelTarget } from "@rumik/web-ui";
import type { LocalRow } from "@rumik/domain/repositories";
import type { PinRef } from "@rumik/domain/views";

/**
 * The web app's side of the rail + panel navigation, as pure functions: which panel row a URL
 * lights up, where each rail area leads, and the open-issue counts of the Issues panel. The shell
 * component only feeds these and renders the result.
 */

type TeamRef = { id: string; key: string };

/**
 * The place a URL shows, in the panel's app-neutral terms, so the matching row is selected.
 * `null` for a path that is not a workspace screen or a team the member is not in.
 */
export function panelTargetOfPath(
  pathname: string,
  base: string,
  teams: readonly TeamRef[],
  search: {
    view?: string | undefined;
    hash?: string | undefined;
    filter?: string | undefined;
    sprint?: string | undefined;
  },
): PanelTarget | null {
  if (pathname === base || pathname === `${base}/`) {
    // `?filter=` picks one of Home's lists; the plain Home has no row of its own in the panel.
    return search.filter === "assigned" || search.filter === "created"
      ? { kind: "filter", filter: search.filter }
      : { kind: "home" };
  }
  const fixed: Record<string, PanelTarget> = {
    [`${base}/today`]: { kind: "today" },
    [`${base}/this-week`]: { kind: "this-week" },
    [`${base}/inbox`]: { kind: "inbox" },
    [`${base}/trash`]: { kind: "trash" },
    [`${base}/docs`]: { kind: "workspace-docs" },
    [`${base}/workspace`]: { kind: "workspace" },
    [`${base}/teams`]: { kind: "teams" },
    [`${base}/preferences`]: { kind: "settings" },
    [`${base}/settings/agents`]: { kind: "agents" },
    [`${base}/settings/general`]: { kind: "general" },
    [`${base}/settings/members`]: { kind: "members" },
    [`${base}/settings/integrations`]: { kind: "integrations" },
    [`${base}/settings/usage`]: { kind: "usage" },
    [`${base}/settings/security-log`]: { kind: "security-log" },
  };
  // The Calendar has one row per sprint: `?sprint=` is the one whose detail is open.
  if (pathname === `${base}/calendar`) {
    return search.sprint === undefined || search.sprint === ""
      ? null
      : { kind: "calendar-sprint", sprintId: search.sprint };
  }
  // Workspace and Teams are one page; the Teams row is its `#teams` anchor.
  if (pathname === `${base}/workspace` && search.hash === "teams") return { kind: "teams" };
  const exact = fixed[pathname];
  if (exact !== undefined) return exact;
  const match = /^(.*)\/team\/([^/]+)(?:\/(issues|docs|sprints|settings)(\/.*)?)?\/?$/.exec(
    pathname,
  );
  if (match === null || match[1] !== base) return null;
  const teamId = teams.find((entry) => entry.key === decodeURIComponent(match[2] ?? ""))?.id;
  if (teamId === undefined) return null;
  switch (match[3]) {
    case undefined:
      // The overview is in the Issues area (AC22): the team's Issues row stands for it.
      return { kind: "team-issues", teamId };
    case "settings":
      // The team's settings are a page of the Settings area's team list.
      return { kind: "team", teamId };
    case "issues":
      // `?view=` picks a preset or a saved view; the default (and "all-issues") is the Issues row.
      return search.view !== undefined && search.view !== "" && search.view !== "all-issues"
        ? { kind: "team-views", teamId }
        : { kind: "team-issues", teamId };
    case "sprints":
      return { kind: "team-sprints", teamId };
    default:
      return { kind: "team-docs", teamId };
  }
}

export type AreaContext = {
  slug: string;
  /** The team the URL is on, if any. */
  teamKey: string | undefined;
  /** The member's first team, where Issues goes outside a team. */
  firstTeamKey?: string | undefined;
};

export type RouteDescriptor = {
  to: string;
  params: Record<string, string>;
  search?: Record<string, unknown>;
  hash?: string;
};

/**
 * Where a rail area (or its `G` chord) goes on the web: the same place the old sidebar's row
 * went. Issues keeps the team the member is in, else the first team, else the Workspace page's
 * teams list (where a member with no team joins or requests one). `null` for an area with no web
 * screen.
 */
export function areaDestination(area: AreaId, context: AreaContext): RouteDescriptor | null {
  const { slug } = context;
  switch (area) {
    case "home":
      return { to: "/w/$slug", params: { slug } };
    case "inbox":
      return { to: "/w/$slug/inbox", params: { slug } };
    case "issues": {
      const teamKey = context.teamKey ?? context.firstTeamKey;
      if (teamKey === undefined) {
        return { to: "/w/$slug/workspace", params: { slug }, hash: "teams" };
      }
      return {
        to: "/w/$slug/team/$teamKey/issues",
        params: { slug, teamKey },
        search: { layout: "board", peek: undefined },
      };
    }
    case "docs":
      return { to: "/w/$slug/docs", params: { slug }, search: { doc: undefined, tab: "editor" } };
    case "settings":
      return { to: "/w/$slug/preferences", params: { slug } };
    case "calendar":
      return { to: "/w/$slug/calendar", params: { slug }, search: { sprint: undefined } };
    case "notes":
      return { to: "/w/$slug/notes", params: { slug } };
  }
}

/** Open issues per team from the replica: live rows whose status is not completed or canceled. */
export function openIssuesByTeam(
  issues: readonly LocalRow[],
  statuses: readonly LocalRow[],
): Map<string, number> {
  const categoryById = new Map(
    statuses
      .filter((row) => row.data.archivedAt === undefined)
      .map((row) => [row.id, String(row.data.category)]),
  );
  const counts = new Map<string, number>();
  for (const issue of issues) {
    if (issue.data.archivedAt !== undefined || !issue.scopeKey.startsWith("team:")) continue;
    const category = categoryById.get(String(issue.data.statusId)) ?? "backlog";
    if (category === "completed" || category === "canceled") continue;
    const teamId = issue.scopeKey.slice("team:".length);
    counts.set(teamId, (counts.get(teamId) ?? 0) + 1);
  }
  return counts;
}

/** A pin as the shell keeps it: the ref the member pinned and the team it opens in, if any. */
export type PinDestinationInput = { ref: PinRef; teamIds: readonly string[] };

/**
 * Where a pin leads. A team, a team preset and a team's shared view open that team's issues (a
 * preset or view as `?view=`); a private view opens in the first team its filters name that the
 * member can open, else in the first team, since with no team filter it applies to every team. The personal presets open their own screens: Today, This week, and "My active work" as
 * Home's "Assigned to me". `null` when the pin needs a team the member has none of.
 */
export function pinDestination(
  pin: PinDestinationInput,
  context: {
    slug: string;
    /** The key of a team the member can open, or `undefined`/empty when there is none. */
    teamKeyOf(teamId: string): string | undefined;
    firstTeamKey?: string | undefined;
  },
): RouteDescriptor | null {
  const { slug } = context;
  const issuesOf = (teamKey: string, view?: string): RouteDescriptor => ({
    to: "/w/$slug/team/$teamKey/issues",
    params: { slug, teamKey },
    search: { layout: "board", peek: undefined, ...(view === undefined ? {} : { view }) },
  });
  const pinned = pin.teamIds.length > 0;
  const teamKey = pinned
    ? pin.teamIds.map((id) => context.teamKeyOf(id)).find((key) => key !== undefined && key !== "")
    : context.firstTeamKey;
  const { ref } = pin;
  if (ref.kind === "team") return teamKey === undefined ? null : issuesOf(teamKey);
  if (ref.kind === "view") return teamKey === undefined ? null : issuesOf(teamKey, ref.id);
  if (pinned) return teamKey === undefined ? null : issuesOf(teamKey, ref.id);
  switch (ref.id) {
    case "today":
      return { to: "/w/$slug/today", params: { slug } };
    case "this-week":
      return { to: "/w/$slug/this-week", params: { slug } };
    default:
      return { to: "/w/$slug", params: { slug }, search: { filter: "assigned" } };
  }
}
