/**
 * The workspace sidebar's navigation model, built once from data both apps hold. The web and the
 * desktop feed it the same inputs and map each `NavTarget` to their own route or tab, so the item
 * list, its order, its icons and its counts cannot drift between the two.
 */

/** The icon of a row; `SidebarNav` maps each name to the same glyph in every app. */
export type NavIcon =
  | "home"
  | "today"
  | "week"
  | "docs"
  | "notes"
  | "agents"
  | "issues"
  | "sprints"
  | "draft"
  | "settings"
  | "integrations"
  | "usage"
  | "team";

/** Where a row leads, as the app-neutral name of a place. Each app resolves it to a route or tab. */
export type NavTarget =
  | { kind: "home" }
  | { kind: "today" }
  | { kind: "this-week" }
  | { kind: "workspace-docs" }
  /** The member's own Quick Notes (a desktop screen). */
  | { kind: "notes" }
  | { kind: "team-issues"; teamId: string }
  | { kind: "team-docs"; teamId: string }
  | { kind: "team-sprints"; teamId: string }
  /** The Workspace page: what a workspace is, who is in it, its teams and what each role can do. */
  | { kind: "workspace" }
  /** A team's overview page: its lead, members, agents and, for a member, its work. */
  | { kind: "team"; teamId: string }
  | { kind: "agents" }
  | { kind: "general" }
  | { kind: "settings" }
  | { kind: "integrations" }
  | { kind: "usage" };

export type NavLink = {
  kind: "link";
  id: string;
  label: string;
  icon: NavIcon;
  target: NavTarget;
  count?: number;
  selected: boolean;
  level: 0 | 1;
};

/** A team row with its children (Issues, Docs). `open` is the default; the tree toggles it. */
export type NavTeam = {
  kind: "team";
  id: string;
  teamId: string;
  teamKey: string;
  label: string;
  open: boolean;
  children: NavLink[];
};

export type NavEntry = NavLink | NavTeam;

export type NavSection = { id: string; label?: string; entries: NavEntry[] };

export type NavTeamInput = { id: string; key: string; name: string };

/** The words of the sidebar rows and sections. Each app passes its translations; the rest are English. */
export type NavCopy = {
  home: string;
  today: string;
  thisWeek: string;
  workspaceDocs: string;
  notes: string;
  agents: string;
  teams: string;
  overview: string;
  issues: string;
  sprints: string;
  docs: string;
  privateDrafts: string;
  workspace: string;
  general: string;
  settings: string;
  integrations: string;
  usageAndQuotas: string;
};

export const DEFAULT_NAV_COPY: NavCopy = {
  home: "Home",
  today: "Today",
  thisWeek: "This week",
  workspaceDocs: "Workspace Docs",
  notes: "Notes",
  agents: "Agents",
  teams: "Teams",
  overview: "Overview",
  issues: "Issues",
  sprints: "Sprints",
  docs: "Docs",
  privateDrafts: "Private drafts",
  workspace: "Workspace",
  general: "General",
  settings: "Settings",
  integrations: "Integrations",
  usageAndQuotas: "Usage & Quotas",
};

export type WorkspaceNavInput = {
  /** The teams the member is in, in sidebar order. */
  teams: readonly NavTeamInput[];
  /** Open issue count per team id; a team without an entry shows no count. */
  openIssues?: ReadonlyMap<string, number>;
  /** The member's open private draft, when it has ops and its team is listed. */
  draft: { id: string; name: string; count: number; teamId: string } | null;
  /** The place on screen, or `null` when none is shown (for example, signed out). */
  current: NavTarget | null;
  /**
   * Which workspace-level rows this app has screens for. Web: `home`, `integrations` and `usage`
   * for admins; desktop: `settings` (its own device and account page), never the web-only ones.
   */
  options: {
    home: boolean;
    general?: boolean;
    settings: boolean;
    integrations: boolean;
    usage: boolean;
    /**
     * The app has the Workspace and Team overview pages: each team lists an `Overview` row first.
     * Both apps turn it on: the web opens the pages as routes, the desktop as tabs.
     */
    directory?: boolean;
    /** The app has the Quick Notes screen: a `Notes` row follows Workspace Docs. Desktop only. */
    notes?: boolean;
    /** The app has the Sprints screen: each team lists a `Sprints` row between Issues and Docs. */
    sprints?: boolean;
  };
  /** The row and section words; a missing one stays English (`DEFAULT_NAV_COPY`). */
  copy?: Partial<NavCopy>;
};

/** Two targets name the same place. Team targets also match on the team id. */
export function sameTarget(a: NavTarget | null, b: NavTarget): boolean {
  if (a === null) return false;
  if (a.kind === "team-issues" && b.kind === "team-issues") return a.teamId === b.teamId;
  if (a.kind === "team-docs" && b.kind === "team-docs") return a.teamId === b.teamId;
  if (a.kind === "team-sprints" && b.kind === "team-sprints") return a.teamId === b.teamId;
  if (a.kind === "team" && b.kind === "team") return a.teamId === b.teamId;
  return (
    a.kind === b.kind &&
    a.kind !== "team-issues" &&
    a.kind !== "team-docs" &&
    a.kind !== "team-sprints" &&
    a.kind !== "team"
  );
}

function link(
  id: string,
  label: string,
  icon: NavIcon,
  target: NavTarget,
  current: NavTarget | null,
  extra: { count?: number; level?: 0 | 1 } = {},
): NavLink {
  return {
    kind: "link",
    id,
    label,
    icon,
    target,
    selected: sameTarget(current, target),
    level: extra.level ?? 0,
    ...(extra.count === undefined ? {} : { count: extra.count }),
  };
}

/** Builds the sidebar's sections. Pure: the same input always yields the same model. */
export function buildWorkspaceNav(input: WorkspaceNavInput): NavSection[] {
  const { current, options, openIssues, teams } = input;
  const copy: NavCopy = { ...DEFAULT_NAV_COPY, ...input.copy };
  const sections: NavSection[] = [];

  const top: NavLink[] = [];
  if (options.home) top.push(link("home", copy.home, "home", { kind: "home" }, current));
  top.push(
    link("today", copy.today, "today", { kind: "today" }, current),
    link("this-week", copy.thisWeek, "week", { kind: "this-week" }, current),
    link("workspace-docs", copy.workspaceDocs, "docs", { kind: "workspace-docs" }, current),
    ...(options.notes === true
      ? [link("notes", copy.notes, "notes", { kind: "notes" }, current)]
      : []),
    link("agents", copy.agents, "agents", { kind: "agents" }, current),
  );
  sections.push({ id: "top", entries: top });

  if (teams.length > 0) {
    sections.push({
      id: "teams",
      label: copy.teams,
      entries: teams.map((team): NavTeam => {
        const issuesTarget: NavTarget = { kind: "team-issues", teamId: team.id };
        const docsTarget: NavTarget = { kind: "team-docs", teamId: team.id };
        const sprintsTarget: NavTarget = { kind: "team-sprints", teamId: team.id };
        const count = openIssues?.get(team.id);
        const overviewTarget: NavTarget = { kind: "team", teamId: team.id };
        const children = [
          ...(options.directory === true
            ? [
                link(`${team.id}:overview`, copy.overview, "team", overviewTarget, current, {
                  level: 1,
                }),
              ]
            : []),
          link(
            `${team.id}:issues`,
            copy.issues,
            "issues",
            issuesTarget,
            current,
            count === undefined ? { level: 1 } : { count, level: 1 },
          ),
          ...(options.sprints === true
            ? [
                link(`${team.id}:sprints`, copy.sprints, "sprints", sprintsTarget, current, {
                  level: 1,
                }),
              ]
            : []),
          link(`${team.id}:docs`, copy.docs, "docs", docsTarget, current, { level: 1 }),
        ];
        return {
          kind: "team",
          id: `team:${team.id}`,
          teamId: team.id,
          teamKey: team.key,
          label: team.name,
          open: children.some((child) => child.selected),
          children,
        };
      }),
    });
  }

  const draftTeam =
    input.draft === null ? undefined : teams.find((team) => team.id === input.draft?.teamId);
  if (input.draft !== null && input.draft.count > 0 && draftTeam !== undefined) {
    sections.push({
      id: "drafts",
      label: copy.privateDrafts,
      entries: [
        // The row shares the team's Issues target, so `sameTarget` would also select it next to
        // that team's own row. It is never marked selected: the Issues row already shows the place.
        {
          ...link(
            `draft:${input.draft.id}`,
            input.draft.name,
            "draft",
            { kind: "team-issues", teamId: draftTeam.id },
            current,
            { count: input.draft.count },
          ),
          selected: false,
        },
      ],
    });
  }

  const workspace: NavLink[] = [];
  if (options.general)
    workspace.push(link("general", copy.general, "settings", { kind: "general" }, current));
  if (options.settings) {
    workspace.push(
      link(
        "settings",
        copy.settings,
        options.general ? "team" : "settings",
        { kind: "settings" },
        current,
      ),
    );
  }
  if (options.integrations) {
    workspace.push(
      link("integrations", copy.integrations, "integrations", { kind: "integrations" }, current),
    );
  }
  if (options.usage)
    workspace.push(link("usage", copy.usageAndQuotas, "usage", { kind: "usage" }, current));
  if (workspace.length > 0)
    sections.push({ id: "workspace", label: copy.workspace, entries: workspace });

  return sections;
}
