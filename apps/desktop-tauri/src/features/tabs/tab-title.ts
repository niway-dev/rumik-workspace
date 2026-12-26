import type { LocalRow } from "@rumik/domain/repositories";
import {
  DEFAULT_SELECTION,
  PRESET_LABELS,
  type PresetId,
  resolveSelection,
} from "@rumik/domain/views";
import { issueKeyOf } from "@rumik/sync-react";
import type { DesktopLocation } from "./desktop-location";

/** What a tab title is read from: the replica rows only, never a copy kept in the tab. */
export type TitleRows = {
  workspace: LocalRow | null;
  teams: LocalRow[];
  issues: LocalRow[];
  /** The member's saved views; a tab on one is titled with its name. Absent reads as none. */
  views?: LocalRow[];
  /** The synced doc rows; a tab on one doc is titled with it. Absent reads as none. */
  docs?: LocalRow[];
  /** The synced note rows; a tab on one note is titled with it. Absent reads as none. */
  notes?: LocalRow[];
  /** The warm scope keys; `undefined` while the access state is still loading. */
  warm: ReadonlySet<string> | undefined;
};

/** The words for the places that have no name of their own, in the app's language. */
export type TabWords = {
  settings: string;
  /** A tab whose team the member lost or never had; the bar strikes it through. */
  unavailable: string;
  issues: string;
  inbox: string;
  home: string;
  calendar: string;
  trash: string;
  workspace: string;
  overview: string;
  today: string;
  thisWeek: string;
  notes: string;
  knowledgeBank: string;
  untitled: string;
  docs: string;
  sprints: string;
  /** Stands in for the key of an issue the server has not accepted yet. */
  unsynced: string;
  presets: Readonly<Record<PresetId, string>>;
};

export const ENGLISH_TAB_WORDS: TabWords = {
  settings: "Settings",
  unavailable: "Unavailable",
  issues: "Issues",
  inbox: "Inbox",
  home: "Home",
  calendar: "Calendar",
  trash: "Trash",
  workspace: "Workspace",
  overview: "Overview",
  today: "Today",
  thisWeek: "This week",
  notes: "Notes",
  knowledgeBank: "Knowledge bank",
  untitled: "Untitled",
  docs: "Docs",
  sprints: "Sprints",
  unsynced: "Not synced yet",
  presets: PRESET_LABELS,
};

const isWarm = (rows: TitleRows, scopeKey: string) =>
  rows.warm === undefined || rows.warm.has(scopeKey);

/** The name of the view a team tab is on; `null` for All issues and for a view that cannot open. */
function viewTitle(view: string | undefined, rows: TitleRows, words: TabWords): string | null {
  const live = (rows.views ?? []).filter((row) => row.data.archivedAt === undefined);
  const selection = resolveSelection([view], new Set(live.map((row) => row.id)));
  if (selection.kind === "preset") {
    return selection.id === DEFAULT_SELECTION.id ? null : words.presets[selection.id];
  }
  const name = live.find((row) => row.id === selection.id)?.data.name;
  return typeof name === "string" && name !== "" ? name : null;
}

/** A tab's title, and whether it is the lost-team placeholder rather than a real name. */
export type TabTitle = { title: string; lost: boolean };

/**
 * A tab's title, derived on every render from the replica so a rename or a revoked scope shows at
 * once and nothing persisted can go stale. An issue that was rejected, moved to a scope the member
 * cannot read, or never existed only drops the key; a team the member lost reads "Unavailable".
 */
export function tabTitleState(
  location: DesktopLocation,
  rows: TitleRows,
  given: Partial<TabWords> = {},
): TabTitle {
  const words: TabWords = { ...ENGLISH_TAB_WORDS, ...given };
  const lost: TabTitle = { title: words.unavailable, lost: true };
  const shown = (title: string): TabTitle => ({ title, lost: false });
  if (location.kind === "settings") return shown(words.settings);
  if (location.kind === "issues-empty") return shown(words.issues);
  if (location.kind === "inbox") return shown(words.inbox);
  if (location.kind === "home") return shown(words.home);
  if (location.kind === "calendar") return shown(words.calendar);
  if (location.kind === "trash") return shown(words.trash);
  if (location.kind === "workspace") return shown(words.workspace);
  if (location.kind === "team") {
    // The roster and the team rows are in `ws`, so an overview needs no warm team scope: only a
    // team that is gone (archived or never synced) reads as lost.
    const overview = rows.teams.find((row) => row.id === location.teamId);
    const { name, key } = overview?.data ?? {};
    const label =
      typeof name === "string" && name !== "" ? name : typeof key === "string" ? key : "";
    return label === "" ? lost : shown(`${label} · ${words.overview}`);
  }
  if (location.kind === "my-day")
    return shown(location.view === "today" ? words.today : words.thisWeek);
  if (location.kind === "notes") {
    const note = (rows.notes ?? []).find((row) => row.id === location.noteId);
    const title = note?.data.title;
    return shown(typeof title === "string" && title !== "" ? title : words.notes);
  }
  if (location.kind === "docs") {
    if (location.tab === "table") return shown(words.knowledgeBank);
    const doc = (rows.docs ?? []).find((row) => row.id === location.docId);
    const title = doc?.data.title;
    if (doc !== undefined && typeof title === "string")
      return shown(title === "" ? words.untitled : title);
    return shown(words.docs);
  }
  const team = rows.teams.find((row) => row.id === location.teamId);
  if (team === undefined || !isWarm(rows, `team:${location.teamId}`)) return lost;
  const { name, key } = team.data;
  const teamName =
    typeof name === "string" && name !== "" ? name : typeof key === "string" ? key : "";
  if (teamName === "") return lost;
  if (location.kind === "sprints") return shown(`${teamName} · ${words.sprints}`);
  if (location.peekIssueId === null) {
    const viewName = viewTitle(location.view, rows, words);
    return shown(viewName === null ? teamName : `${teamName} · ${viewName}`);
  }
  const issue = rows.issues.find((row) => row.id === location.peekIssueId);
  if (issue === undefined || issue.data.archivedAt !== undefined || !isWarm(rows, issue.scopeKey)) {
    return shown(teamName);
  }
  return shown(`${teamName} · ${issueKeyOf(issue, rows.workspace) ?? words.unsynced}`);
}

/** The tab's title text alone. */
export const tabTitle = (location: DesktopLocation, rows: TitleRows): string =>
  tabTitleState(location, rows).title;
