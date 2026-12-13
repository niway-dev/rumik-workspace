import type { LocalRow } from "@rumik/domain/repositories";
import { issueKeyOf } from "@rumik/sync-react";
import type { DesktopLocation } from "./desktop-location";

/** What a tab title is read from: the replica rows only, never a copy kept in the tab. */
export type TitleRows = {
  workspace: LocalRow | null;
  teams: LocalRow[];
  issues: LocalRow[];
  /** The warm scope keys; `undefined` while the access state is still loading. */
  warm: ReadonlySet<string> | undefined;
};

/** The title of a tab whose team the member lost or never had; the bar strikes it through. */
export const UNAVAILABLE = "Unavailable";

const isWarm = (rows: TitleRows, scopeKey: string) =>
  rows.warm === undefined || rows.warm.has(scopeKey);

/** A tab's title, and whether it is the lost-team placeholder rather than a real name. */
export type TabTitle = { title: string; lost: boolean };

/**
 * A tab's title, derived on every render from the replica so a rename or a revoked scope shows at
 * once and nothing persisted can go stale. An issue that was rejected, moved to a scope the member
 * cannot read, or never existed only drops the key; a team the member lost reads "Unavailable".
 */
export function tabTitleState(location: DesktopLocation, rows: TitleRows): TabTitle {
  const lost: TabTitle = { title: UNAVAILABLE, lost: true };
  const shown = (title: string): TabTitle => ({ title, lost: false });
  if (location.kind === "settings") return shown("Settings");
  if (location.kind === "my-day") return shown(location.view === "today" ? "Today" : "This week");
  const team = rows.teams.find((row) => row.id === location.teamId);
  if (team === undefined || !isWarm(rows, `team:${location.teamId}`)) return lost;
  const { name, key } = team.data;
  const teamName =
    typeof name === "string" && name !== "" ? name : typeof key === "string" ? key : "";
  if (teamName === "") return lost;
  if (location.peekIssueId === null) return shown(teamName);
  const issue = rows.issues.find((row) => row.id === location.peekIssueId);
  if (issue === undefined || issue.data.archivedAt !== undefined || !isWarm(rows, issue.scopeKey)) {
    return shown(teamName);
  }
  return shown(`${teamName} · ${issueKeyOf(issue, rows.workspace) ?? "DRAFT"}`);
}

/** The tab's title text alone. */
export const tabTitle = (location: DesktopLocation, rows: TitleRows): string =>
  tabTitleState(location, rows).title;
