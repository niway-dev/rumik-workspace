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
      to: "/w/$slug/team/$teamKey/settings" | "/w/$slug/team/$teamKey/sprints";
      params: { slug: string; teamKey: string };
    }
);

type TeamRef = { id: string; key: string };

const PAGE_PATHS = {
  preferences: "/w/$slug/preferences",
  shortcuts: "/w/$slug/settings/shortcuts",
  accounts: "/w/$slug/settings/accounts",
  issues: "/w/$slug/settings/issues",
  docs: "/w/$slug/settings/docs",
  general: "/w/$slug/settings/general",
  members: "/w/$slug/settings/members",
  teams: "/w/$slug/settings/teams",
  agents: "/w/$slug/settings/agents",
  integrations: "/w/$slug/settings/integrations",
  usage: "/w/$slug/settings/usage",
} as const satisfies Partial<Record<SettingsPageId, string>>;

function hasWebPage(page: SettingsPageId): page is keyof typeof PAGE_PATHS {
  return Object.hasOwn(PAGE_PATHS, page);
}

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
  if (isTeamSettingsPageId(target.page)) {
    const teamKey = teams.find((team) => team.id === target.teamId)?.key;
    if (teamKey === undefined) return null;
    if (target.page === "team-sprints") {
      return { to: "/w/$slug/team/$teamKey/sprints", params: { slug, teamKey } };
    }
    // One route holds the team's other pages until each has its own: the hash says which.
    const section = hash ?? (target.page === "team-general" ? undefined : target.page);
    return {
      to: "/w/$slug/team/$teamKey/settings",
      params: { slug, teamKey },
      ...(section === undefined ? {} : { hash: section }),
    };
  }
  if (!hasWebPage(target.page)) return null;
  const to = PAGE_PATHS[target.page];
  return { to, params: { slug }, ...(hash === undefined ? {} : { hash }) };
}

/** The team page a hash of the team settings route names, by page id or by one of its settings. */
export function teamSettingsPageOfHash(hash: string): TeamSettingsPageId {
  if (isTeamSettingsPageId(hash)) return hash;
  const page = SETTINGS.find((setting) => setting.id === hash)?.page;
  return isTeamSettingsPageId(page) ? page : "team-general";
}

/** The page the address shows, or `null` outside Settings. */
export function currentSettingsOf(
  pathname: string,
  base: string,
  hash: string,
  teams: readonly TeamRef[],
): { page: SettingsPageId; teamId?: string } | null {
  const path = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (path === `${base}/preferences` || path === `${base}/settings`) return { page: "preferences" };
  if (path.startsWith(`${base}/settings/`)) {
    const page = path.slice(`${base}/settings/`.length);
    return isSettingsPageId(page) && !isTeamSettingsPageId(page) ? { page } : null;
  }
  if (!path.startsWith(`${base}/team/`)) return null;
  const [teamKey, screen] = path.slice(`${base}/team/`.length).split("/");
  const teamId = teams.find((team) => team.key === decodeURIComponent(teamKey ?? ""))?.id;
  if (teamId === undefined) return null;
  if (screen === "settings") return { page: teamSettingsPageOfHash(hash), teamId };
  return null;
}
