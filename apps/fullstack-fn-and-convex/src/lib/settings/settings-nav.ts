import {
  SETTINGS,
  isSettingsPageId,
  isTeamSettingsPageId,
  type SettingsPageId,
  type SettingsTarget,
  type TeamSettingsPageId,
} from "@rumik/web-ui";

/**
 * The web app's side of the Settings sidebar, as pure functions: where a page or a single setting
 * lives, and which one the address shows. The hash carries the setting a search result points at.
 */

export type SettingsDestination = { hash?: string } & (
  | { to: (typeof PAGE_PATHS)[keyof typeof PAGE_PATHS]; params: { slug: string } }
  | {
      to: (typeof TEAM_PAGE_PATHS)[keyof typeof TEAM_PAGE_PATHS];
      params: { slug: string; teamKey: string };
    }
);

type TeamRef = { id: string; key: string };

const PAGE_PATHS = {
  preferences: "/w/$slug/preferences",
  shortcuts: "/w/$slug/settings/shortcuts",
  accounts: "/w/$slug/settings/accounts",
  developer: "/w/$slug/settings/developer",
  issues: "/w/$slug/settings/issues",
  docs: "/w/$slug/settings/docs",
  general: "/w/$slug/settings/general",
  members: "/w/$slug/settings/members",
  teams: "/w/$slug/settings/teams",
  agents: "/w/$slug/settings/agents",
  integrations: "/w/$slug/settings/integrations",
  usage: "/w/$slug/settings/usage",
  "security-log": "/w/$slug/settings/security-log",
} as const satisfies Partial<Record<SettingsPageId, string>>;

function hasWebPage(page: SettingsPageId): page is keyof typeof PAGE_PATHS {
  return Object.hasOwn(PAGE_PATHS, page);
}

/** Each team page's address. General is the settings address itself. */
const TEAM_PAGE_PATHS = {
  "team-general": "/w/$slug/team/$teamKey/settings",
  "team-members": "/w/$slug/team/$teamKey/settings/members",
  "team-statuses": "/w/$slug/team/$teamKey/settings/statuses",
  "team-labels": "/w/$slug/team/$teamKey/settings/labels",
  "team-projects": "/w/$slug/team/$teamKey/settings/projects",
  "team-sprints": "/w/$slug/team/$teamKey/settings/sprints",
  "team-github": "/w/$slug/team/$teamKey/settings/github",
} as const satisfies Record<TeamSettingsPageId, string>;

/**
 * Where a row or a search result leads. `null` for what the web has no screen for (Notes and AI
 * are the desktop's), or a team that is gone.
 */
export function settingsDestinationOf(
  slug: string,
  target: SettingsTarget,
  teams: readonly TeamRef[],
): SettingsDestination | null {
  const hash = target.settingId;
  const anchor = hash === undefined ? {} : { hash };
  if (isTeamSettingsPageId(target.page)) {
    const teamKey = teams.find((team) => team.id === target.teamId)?.key;
    if (teamKey === undefined) return null;
    return { to: TEAM_PAGE_PATHS[target.page], params: { slug, teamKey }, ...anchor };
  }
  if (!hasWebPage(target.page)) return null;
  return { to: PAGE_PATHS[target.page], params: { slug }, ...anchor };
}

/** The team page a hash names, by page id or by one of its settings. */
export function teamSettingsPageOfHash(hash: string): TeamSettingsPageId {
  if (isTeamSettingsPageId(hash)) return hash;
  const page = SETTINGS.find((setting) => setting.id === hash)?.page;
  return isTeamSettingsPageId(page) ? page : "team-general";
}

/**
 * Where an address of the single team settings page (`/settings#team-labels`) now lives, or `null`
 * when the hash names nothing outside General.
 */
export function teamSettingsRedirectOf(slug: string, teamKey: string, hash: string) {
  const page = teamSettingsPageOfHash(hash);
  if (page === "team-general") return null;
  return {
    to: TEAM_PAGE_PATHS[page],
    params: { slug, teamKey },
    // A page's own id named its section; a setting's id still points at its row.
    ...(isTeamSettingsPageId(hash) ? {} : { hash }),
  };
}

/** The page the address shows, or `null` outside Settings. */
export function currentSettingsOf(
  pathname: string,
  base: string,
  teams: readonly TeamRef[],
): { page: SettingsPageId; teamId?: string } | null {
  const path = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (path === `${base}/preferences` || path === `${base}/settings`) return { page: "preferences" };
  if (path.startsWith(`${base}/settings/`)) {
    const page = path.slice(`${base}/settings/`.length);
    return isSettingsPageId(page) && !isTeamSettingsPageId(page) ? { page } : null;
  }
  if (!path.startsWith(`${base}/team/`)) return null;
  const [teamKey, screen, section] = path.slice(`${base}/team/`.length).split("/");
  const teamId = teams.find((team) => encodeURIComponent(team.key) === teamKey)?.id;
  if (teamId === undefined) return null;
  if (screen !== "settings") return null;
  const page = `team-${section ?? "general"}`;
  return isTeamSettingsPageId(page) ? { page, teamId } : null;
}
