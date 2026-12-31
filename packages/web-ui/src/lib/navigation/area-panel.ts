/**
 * The content of the rail's panel, one model per area, built once from data both apps hold. The
 * web and the desktop feed it the same inputs and resolve each `PanelTarget` to their own route
 * or tab, so the rows, their order and their labels cannot drift between the two.
 *
 * Docs and Notes are not built here: their panel is a screen of its own (the docs explorer, the
 * notes list), so the model names it in `slot` and the app renders it inside the shared panel.
 */
import type { NavTarget, NavTeamInput } from "../../components/rumik/workspace-nav";
import { AREAS, type AppId, type AreaId } from "./areas";

/** The "my work" filters of Home's panel. */
export type HomeFilter = "assigned" | "created";

/** Where a panel row leads, as the app-neutral name of a place. Each app resolves it. */
export type PanelTarget =
  | NavTarget
  | { kind: "team-views"; teamId: string }
  | { kind: "members" }
  | { kind: "teams" }
  | { kind: "inbox" }
  | { kind: "trash" }
  | { kind: "filter"; filter: HomeFilter }
  | { kind: "pin"; pinId: string }
  /** A sprint of the Calendar: the Calendar opens with its detail showing. */
  | { kind: "calendar-sprint"; sprintId: string }
  | { kind: "security-log" };

export type PanelIcon =
  | "today"
  | "week"
  | "inbox"
  | "trash"
  | "assigned"
  | "created"
  | "pin"
  | "agents"
  | "issues"
  | "sprints"
  | "views"
  | "team"
  | "preferences"
  | "workspace"
  | "teams"
  | "general"
  | "members"
  | "integrations"
  | "usage";

export type PanelLink = {
  kind: "link";
  id: string;
  label: string;
  icon: PanelIcon;
  target: PanelTarget;
  count?: number;
  selected: boolean;
  /** Under a team group the row is one level in. */
  level: 0 | 1;
};

/** A team with its children (Issues, Sprints, Views). The panel opens and closes it. */
export type PanelGroup = {
  kind: "group";
  id: string;
  teamId: string;
  teamKey: string;
  label: string;
  open: boolean;
  children: PanelLink[];
};

export type PanelItem = PanelLink | PanelGroup;

export type PanelSection = { id: string; label?: string; items: PanelItem[] };

/** The screens an app renders inside the panel instead of rows. */
export type PanelSlot = "docs-explorer" | "notes-list" | "settings";

export type PanelModel = {
  area: AreaId;
  title: string;
  sections: PanelSection[];
  /** Rows under the body or the slot, at the panel's foot. */
  foot: PanelLink[];
  slot: PanelSlot | null;
};

/** The words of the panel. Each app passes its translations; a missing one stays English. */
export type PanelCopy = {
  areas: Record<AreaId, string>;
  inbox: string;
  trash: string;
  myWork: string;
  today: string;
  thisWeek: string;
  assignedToMe: string;
  createdByMe: string;
  pins: string;
  workspace: string;
  agents: string;
  teams: string;
  issues: string;
  sprints: string;
  views: string;
  account: string;
  preferences: string;
  general: string;
  members: string;
  integrations: string;
  usageAndQuotas: string;
  overview: string;
};

export const DEFAULT_PANEL_COPY: PanelCopy = {
  areas: Object.fromEntries(AREAS.map((area) => [area.id, area.label])) as Record<AreaId, string>,
  inbox: "Inbox",
  trash: "Trash",
  myWork: "My work",
  today: "Today",
  thisWeek: "This week",
  assignedToMe: "Assigned to me",
  createdByMe: "Created by me",
  pins: "Pins",
  workspace: "Workspace",
  agents: "Agents",
  teams: "Teams",
  issues: "Issues",
  // The product says Sprint, never Cycle.
  sprints: "Sprints",
  views: "Views",
  account: "Account",
  preferences: "Preferences",
  general: "General",
  members: "Members",
  integrations: "Integrations",
  usageAndQuotas: "Usage & Quotas",
  overview: "Overview",
};

export type AreaPanelInput = {
  area: AreaId;
  app: AppId;
  /** The teams the member is in, in panel order. */
  teams: readonly NavTeamInput[];
  /** The place on screen, or `null` when none is shown. */
  current: PanelTarget | null;
  /** Open issue count per team id; a team without an entry shows no count. */
  openIssues?: ReadonlyMap<string, number>;
  /** Counts of Home's filters; a missing one shows no count. */
  homeCounts?: Partial<{ today: number; assigned: number; created: number }>;
  /**
   * Home's "assigned to me" and "created by me" filters. Default true. An app whose Home cannot
   * filter yet passes false: the panel then lists the two Home screens it has (Today, This week).
   */
  homeFilters?: boolean;
  /** The member's pins, shown under Home's filters. */
  pins?: readonly { id: string; label: string }[];
  /** Admin-only settings rows (members, integrations, usage) appear for admins on the web. */
  isAdmin?: boolean;
  /** The app has the Sprints screen: each team lists a `Sprints` row. Default true. */
  sprints?: boolean;
  /**
   * The Calendar's lanes: each team's sprints, in lane order. With it the Calendar's panel lists
   * every team (open) with its sprints under it; without it, only the team rows.
   */
  calendar?: readonly {
    teamId: string;
    sprints: readonly { id: string; label: string }[];
  }[];
  /**
   * The app fills the Settings area with `SettingsPanel` (the `settings` slot) instead of rows.
   * Default false, which keeps the rows.
   */
  settingsSlot?: boolean;
  copy?: Partial<Omit<PanelCopy, "areas">> & { areas?: Partial<Record<AreaId, string>> };
};

/** Two targets name the same place. Team and pin targets also match on their id. */
export function samePanelTarget(a: PanelTarget | null, b: PanelTarget): boolean {
  if (a === null || a.kind !== b.kind) return false;
  if ("teamId" in a && "teamId" in b) return a.teamId === b.teamId;
  if (a.kind === "filter" && b.kind === "filter") return a.filter === b.filter;
  if (a.kind === "pin" && b.kind === "pin") return a.pinId === b.pinId;
  if (a.kind === "calendar-sprint" && b.kind === "calendar-sprint") {
    return a.sprintId === b.sprintId;
  }
  return true;
}

function link(
  id: string,
  label: string,
  icon: PanelIcon,
  target: PanelTarget,
  current: PanelTarget | null,
  extra: { count?: number; level?: 0 | 1 } = {},
): PanelLink {
  return {
    kind: "link",
    id,
    label,
    icon,
    target,
    selected: samePanelTarget(current, target),
    level: extra.level ?? 0,
    ...(extra.count === undefined ? {} : { count: extra.count }),
  };
}

function currentTeamId(current: PanelTarget | null): string | null {
  return current !== null && "teamId" in current ? current.teamId : null;
}

/** Builds the panel of one area. Pure: the same input always yields the same model. */
export function buildAreaPanel(input: AreaPanelInput): PanelModel {
  const { app, area, current, teams } = input;
  const copy: PanelCopy = {
    ...DEFAULT_PANEL_COPY,
    ...input.copy,
    areas: { ...DEFAULT_PANEL_COPY.areas, ...input.copy?.areas },
  };
  const title = copy.areas[area];
  const sections: PanelSection[] = [];
  let slot: PanelSlot | null = null;
  // Archived and deleted issues and docs share one screen, reachable from both areas.
  const foot =
    area === "issues" || area === "docs"
      ? [link("trash", copy.trash, "trash", { kind: "trash" }, current)]
      : [];

  switch (area) {
    case "home": {
      const counts = input.homeCounts ?? {};
      const withCount = (count: number | undefined) => (count === undefined ? {} : { count });
      const filters = input.homeFilters !== false;
      sections.push({
        id: "my-work",
        label: copy.myWork,
        items: [
          link("today", copy.today, "today", { kind: "today" }, current, withCount(counts.today)),
          ...(filters
            ? [
                link(
                  "assigned",
                  copy.assignedToMe,
                  "assigned",
                  { kind: "filter", filter: "assigned" },
                  current,
                  withCount(counts.assigned),
                ),
                link(
                  "created",
                  copy.createdByMe,
                  "created",
                  { kind: "filter", filter: "created" },
                  current,
                  withCount(counts.created),
                ),
              ]
            : [link("this-week", copy.thisWeek, "week", { kind: "this-week" }, current)]),
        ],
      });
      const pins = input.pins ?? [];
      if (pins.length > 0) {
        sections.push({
          id: "pins",
          label: copy.pins,
          items: pins.map((pin) =>
            link(`pin:${pin.id}`, pin.label, "pin", { kind: "pin", pinId: pin.id }, current),
          ),
        });
      }
      break;
    }
    case "inbox": {
      sections.push({
        id: "inbox",
        items: [link("inbox", copy.inbox, "inbox", { kind: "inbox" }, current)],
      });
      break;
    }
    case "issues": {
      sections.push({
        id: "workspace",
        label: copy.workspace,
        items: [link("agents", copy.agents, "agents", { kind: "agents" }, current)],
      });
      const here = currentTeamId(current);
      sections.push({
        id: "teams",
        label: copy.teams,
        items: teams.map(
          (team): PanelGroup => ({
            kind: "group",
            id: `team:${team.id}`,
            teamId: team.id,
            teamKey: team.key,
            label: team.name,
            open: here === team.id,
            children: [
              link(
                `team:${team.id}:issues`,
                copy.issues,
                "issues",
                { kind: "team-issues", teamId: team.id },
                current,
                {
                  level: 1,
                  ...(input.openIssues?.has(team.id) === true
                    ? { count: input.openIssues.get(team.id) }
                    : {}),
                },
              ),
              ...(input.sprints === false
                ? []
                : [
                    link(
                      `team:${team.id}:sprints`,
                      copy.sprints,
                      "sprints",
                      { kind: "team-sprints", teamId: team.id },
                      current,
                      { level: 1 },
                    ),
                  ]),
              link(
                `team:${team.id}:views`,
                copy.views,
                "views",
                { kind: "team-views", teamId: team.id },
                current,
                { level: 1 },
              ),
            ],
          }),
        ),
      });
      break;
    }
    case "docs":
      slot = "docs-explorer";
      break;
    case "notes":
      slot = "notes-list";
      break;
    case "calendar": {
      const lanes = input.calendar;
      sections.push({
        id: "teams",
        label: copy.teams,
        items:
          lanes === undefined
            ? teams.map((team) =>
                link(
                  `team:${team.id}`,
                  team.name,
                  "team",
                  { kind: "team-sprints", teamId: team.id },
                  current,
                ),
              )
            : teams.map(
                (team): PanelGroup => ({
                  kind: "group",
                  id: `team:${team.id}`,
                  teamId: team.id,
                  teamKey: team.key,
                  label: team.name,
                  // The Calendar is the overview of every team: all of them start open.
                  open: true,
                  children: (lanes.find((lane) => lane.teamId === team.id)?.sprints ?? []).map(
                    (sprint) =>
                      link(
                        `team:${team.id}:sprint:${sprint.id}`,
                        sprint.label,
                        "sprints",
                        { kind: "calendar-sprint", sprintId: sprint.id },
                        current,
                        { level: 1 },
                      ),
                  ),
                }),
              ),
      });
      break;
    }
    case "settings": {
      if (input.settingsSlot === true) {
        slot = "settings";
        break;
      }
      sections.push({
        id: "account",
        label: copy.account,
        items: [
          link("preferences", copy.preferences, "preferences", { kind: "settings" }, current),
        ],
      });
      const workspace: PanelLink[] = [
        link("workspace", copy.workspace, "workspace", { kind: "workspace" }, current),
        link("teams", copy.teams, "teams", { kind: "teams" }, current),
      ];
      // The workspace settings pages exist on the web only; the desktop has its own device page.
      if (app === "web") {
        if (input.isAdmin === true) {
          workspace.push(
            link("general", copy.general, "general", { kind: "general" }, current),
            link("members", copy.members, "members", { kind: "members" }, current),
            link(
              "integrations",
              copy.integrations,
              "integrations",
              { kind: "integrations" },
              current,
            ),
            link("usage", copy.usageAndQuotas, "usage", { kind: "usage" }, current),
          );
        }
      }
      sections.push({ id: "workspace", label: copy.workspace, items: workspace });
      if (teams.length > 0) {
        sections.push({
          id: "teams",
          label: copy.teams,
          items: teams.map((team) =>
            link(`team:${team.id}`, team.name, "team", { kind: "team", teamId: team.id }, current),
          ),
        });
      }
      break;
    }
  }
  return { area, title, sections, foot, slot };
}
