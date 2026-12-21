import type { AppId } from "./areas";

/**
 * The rail's New menu: one place to create, instead of a create button on every screen. Pure data
 * and functions so the two apps cannot disagree on what the menu holds or which team an issue
 * created from it lands in.
 */

export const NEW_MENU_ITEM_IDS = ["issue", "doc", "note", "record"] as const;

export type NewMenuItemId = (typeof NEW_MENU_ITEM_IDS)[number];

export type NewMenuItemDef = {
  id: NewMenuItemId;
  /** The apps whose menu holds the item. Recording a meeting lives in the desktop app only. */
  apps: readonly AppId[];
  /** Private to the person (Notes and meetings); the menu draws it dashed, like the Notes area. */
  private: boolean;
};

export const NEW_MENU_ITEMS: readonly NewMenuItemDef[] = [
  { id: "issue", apps: ["web", "desktop"], private: false },
  { id: "doc", apps: ["web", "desktop"], private: false },
  { id: "note", apps: ["web", "desktop"], private: true },
  { id: "record", apps: ["desktop"], private: true },
];

/** The items of one app's menu, in menu order. */
export function newMenuItemsForApp(app: AppId): readonly NewMenuItemDef[] {
  return NEW_MENU_ITEMS.filter((item) => item.apps.includes(app));
}

export type NewMenuTeam = { id: string; label: string };

/** Where New → Issue creates: in a team, after asking for one, or nowhere (the member has none). */
export type NewIssueTarget =
  | { kind: "team"; teamId: string }
  | { kind: "choose" }
  | { kind: "none" };

/**
 * The team a New issue starts in. The team on screen wins; without one, a member of a single team
 * gets that team; a member of several is asked, since guessing would create the issue in a team
 * they did not mean; a member of none cannot create an issue.
 */
export function resolveNewIssueTarget(
  teams: readonly NewMenuTeam[],
  contextTeamId: string | null | undefined,
): NewIssueTarget {
  if (contextTeamId !== null && contextTeamId !== undefined) {
    if (teams.some((team) => team.id === contextTeamId)) {
      return { kind: "team", teamId: contextTeamId };
    }
  }
  const [only, second] = teams;
  if (only === undefined) return { kind: "none" };
  if (second === undefined) return { kind: "team", teamId: only.id };
  return { kind: "choose" };
}
