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

/**
 * A tab's title, derived on every render from the replica so a rename or a revoked scope shows at
 * once and nothing persisted can go stale. An issue that was rejected, moved to a scope the member
 * cannot read, or never existed only drops the key; a team the member lost reads "Unavailable".
 */
export function tabTitle(location: DesktopLocation, rows: TitleRows): string {
  if (location.kind === "settings") return "Settings";
  const team = rows.teams.find((row) => row.id === location.teamId);
  if (team === undefined || !isWarm(rows, `team:${location.teamId}`)) return UNAVAILABLE;
  const { name, key } = team.data;
  const teamName =
    typeof name === "string" && name !== "" ? name : typeof key === "string" ? key : "";
  if (teamName === "") return UNAVAILABLE;
  if (location.peekIssueId === null) return teamName;
  const issue = rows.issues.find((row) => row.id === location.peekIssueId);
  if (issue === undefined || issue.data.archivedAt !== undefined || !isWarm(rows, issue.scopeKey)) {
    return teamName;
  }
  return `${teamName} · ${issueKeyOf(issue, rows.workspace) ?? "DRAFT"}`;
}
