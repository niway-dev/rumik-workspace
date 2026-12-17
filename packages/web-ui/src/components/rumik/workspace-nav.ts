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
  | "agents"
  | "issues"
  | "draft"
  | "settings"
  | "integrations"
  | "usage";

/** Where a row leads, as the app-neutral name of a place. Each app resolves it to a route or tab. */
export type NavTarget =
  | { kind: "home" }
  | { kind: "today" }
  | { kind: "this-week" }
  | { kind: "workspace-docs" }
  | { kind: "team-issues"; teamId: string }
  | { kind: "team-docs"; teamId: string }
  | { kind: "agents" }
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
  options: { home: boolean; settings: boolean; integrations: boolean; usage: boolean };
};

/** Two targets name the same place. Team targets also match on the team id. */
export function sameTarget(a: NavTarget | null, b: NavTarget): boolean {
  if (a === null) return false;
  if (a.kind === "team-issues" && b.kind === "team-issues") return a.teamId === b.teamId;
  if (a.kind === "team-docs" && b.kind === "team-docs") return a.teamId === b.teamId;
  return a.kind === b.kind && a.kind !== "team-issues" && a.kind !== "team-docs";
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
  const sections: NavSection[] = [];

  const top: NavLink[] = [];
  if (options.home) top.push(link("home", "Home", "home", { kind: "home" }, current));
  top.push(
    link("today", "Today", "today", { kind: "today" }, current),
    link("this-week", "This week", "week", { kind: "this-week" }, current),
    link("workspace-docs", "Workspace Docs", "docs", { kind: "workspace-docs" }, current),
    link("agents", "Agents", "agents", { kind: "agents" }, current),
  );
  sections.push({ id: "top", entries: top });

  if (teams.length > 0) {
    sections.push({
      id: "teams",
      label: "Teams",
      entries: teams.map((team): NavTeam => {
        const issuesTarget: NavTarget = { kind: "team-issues", teamId: team.id };
        const docsTarget: NavTarget = { kind: "team-docs", teamId: team.id };
        const count = openIssues?.get(team.id);
        const children = [
          link(
            `${team.id}:issues`,
            "Issues",
            "issues",
            issuesTarget,
            current,
            count === undefined ? { level: 1 } : { count, level: 1 },
          ),
          link(`${team.id}:docs`, "Docs", "docs", docsTarget, current, { level: 1 }),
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
      label: "Private drafts",
      entries: [
        link(
          `draft:${input.draft.id}`,
          input.draft.name,
          "draft",
          { kind: "team-issues", teamId: draftTeam.id },
          current,
          { count: input.draft.count },
        ),
      ],
    });
  }

  const workspace: NavLink[] = [];
  if (options.settings)
    workspace.push(link("settings", "Settings", "settings", { kind: "settings" }, current));
  if (options.integrations) {
    workspace.push(
      link("integrations", "Integrations", "integrations", { kind: "integrations" }, current),
    );
  }
  if (options.usage)
    workspace.push(link("usage", "Usage & Quotas", "usage", { kind: "usage" }, current));
  if (workspace.length > 0)
    sections.push({ id: "workspace", label: "Workspace", entries: workspace });

  return sections;
}
