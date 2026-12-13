import { parseLocation, rootKey, type DesktopLocation } from "./desktop-location";
import {
  MAX_CLOSED,
  MAX_HISTORY,
  MAX_TABS,
  createTabsState,
  type ClosedTabSnapshot,
  type TabEntry,
  type TabsState,
} from "./tabs-reducer";

/** The deployment, user and workspace a tab set belongs to: the same triple the replica is keyed by. */
export type DesktopProfile = { deploymentUrl: string; userId: string; workspaceId: string };

const KEY_PREFIX = "rumik.desktop.tabs:v2:";
/** Where builds before the team location's `view` field kept the tabs; read once, never deleted. */
const V1_KEY_PREFIX = "rumik.desktop.tabs:v1:";
const LAST_TEAM_PREFIX = "rumik.lastTeam:";
const VIEW_KEY = "rumik.desktop.view";
/** The envelope written now. Version 1 (a team location with no `view`) is still read. */
const VERSION = 2;
const READABLE_VERSIONS: readonly unknown[] = [1, 2];

const profileParts = ({ deploymentUrl, userId, workspaceId }: DesktopProfile): string =>
  [deploymentUrl, userId, workspaceId].map(encodeURIComponent).join("|");

export function tabsStorageKey(profile: DesktopProfile): string {
  return `${KEY_PREFIX}${profileParts(profile)}`;
}

const v1StorageKey = (profile: DesktopProfile): string =>
  `${V1_KEY_PREFIX}${profileParts(profile)}`;

/**
 * Profiles whose local data was just removed. A write for one of them is refused, so a store that
 * is still mounted while "Sign out and remove local data" finishes can never bring wiped tabs
 * back through `saveTabs`. Only `openTabsProfile` lifts the refusal.
 */
const disposed = new Set<string>();

/**
 * Starts a session for the profile: writes are accepted again. `DesktopSyncProvider` calls it once
 * when it mounts for a profile; reading tabs (`loadTabs`) never does, so a retry or a late seed
 * while a wipe is finishing cannot lift the refusal.
 */
export function openTabsProfile(profile: DesktopProfile): void {
  disposed.delete(tabsStorageKey(profile));
}

export function createTabId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

type ParsedHistory = { history: DesktopLocation[]; historyIndex: number };

/**
 * Reads one tab's history. An entry that no longer parses is dropped, not the whole tab; when the
 * current entry is the one dropped, the tab sits on the nearest earlier readable one (else the
 * first). A pinned tab keeps only the entries of the current entry's root, the invariant the
 * reducer holds: back and forward on a pinned tab never leave its root.
 */
function parseHistory(
  history: unknown,
  historyIndex: unknown,
  pinned: boolean,
): ParsedHistory | null {
  if (!Array.isArray(history) || history.length < 1 || history.length > MAX_HISTORY) return null;
  if (
    !Number.isInteger(historyIndex) ||
    (historyIndex as number) < 0 ||
    (historyIndex as number) >= history.length
  ) {
    return null;
  }
  const readable = history
    .map((entry, at) => ({ location: parseLocation(entry), at }))
    .filter((entry): entry is { location: DesktopLocation; at: number } => entry.location !== null);
  if (readable.length === 0) return null;
  const earlier = readable.filter((entry) => entry.at <= (historyIndex as number));
  const current = earlier.length > 0 ? earlier[earlier.length - 1]! : readable[0]!;
  const kept = pinned
    ? readable.filter((entry) => rootKey(entry.location) === rootKey(current.location))
    : readable;
  return {
    history: kept.map((entry) => entry.location),
    historyIndex: kept.indexOf(current),
  };
}

function parseTab(value: unknown): TabEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, pinned, history, historyIndex } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || typeof pinned !== "boolean") return null;
  const parsed = parseHistory(history, historyIndex, pinned);
  return parsed === null ? null : { id, pinned, ...parsed };
}

function parseSnapshot(value: unknown): ClosedTabSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const { history, historyIndex, pinned, closedAt } = value as Record<string, unknown>;
  if (typeof pinned !== "boolean" || typeof closedAt !== "number" || !Number.isFinite(closedAt))
    return null;
  const parsed = parseHistory(history, historyIndex, pinned);
  return parsed === null ? null : { ...parsed, pinned, closedAt };
}

/**
 * Reads a persisted envelope. A broken history entry is dropped (see `parseHistory`); anything else
 * that breaks an invariant of `TabsState` rejects the whole envelope. Versions 1 and 2 are read (a
 * version 1 team location simply has no `view`); any other version counts as no state and the next
 * save replaces it. The key carries the version, so an older build keeps reading its own `v1` key
 * and a newer one writes elsewhere; a downgrade loses only what was done after the upgrade.
 */
function parseTabs(raw: string | null): TabsState | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, tabs, activeTabId, closedStack } = value as Record<string, unknown>;
  if (!READABLE_VERSIONS.includes(v) || !Array.isArray(tabs) || !Array.isArray(closedStack))
    return null;
  if (tabs.length < 1 || tabs.length > MAX_TABS || closedStack.length > MAX_CLOSED) return null;
  const parsedTabs = tabs.map(parseTab);
  if (!parsedTabs.every((tab) => tab !== null)) return null;
  const entries = parsedTabs as TabEntry[];
  if (new Set(entries.map((tab) => tab.id)).size !== entries.length) return null;
  const firstUnpinned = entries.findIndex((tab) => !tab.pinned);
  if (firstUnpinned !== -1 && entries.slice(firstUnpinned).some((tab) => tab.pinned)) return null;
  if (typeof activeTabId !== "string" || !entries.some((tab) => tab.id === activeTabId))
    return null;
  const snapshots = closedStack.map(parseSnapshot);
  if (!snapshots.every((snapshot) => snapshot !== null)) return null;
  return { tabs: entries, activeTabId, closedStack: snapshots as ClosedTabSnapshot[] };
}

/**
 * The tabs to open this profile with: its saved state, else one tab seeded from what the
 * single-view desktop kept (`rumik.lastTeam:<workspace>` and `rumik.desktop.view`), else from
 * `fallbackTeamId`, the first warm team. Corrupted or unknown state counts as no state. `null`
 * means no team is known yet, so the caller seeds once the replica has one. Reading never writes.
 * `isWarmTeam` only judges the legacy last team (a saved state keeps its teams, so a team the
 * member lost still shows its "no access" screen): a legacy team that is not warm is skipped.
 */
export function loadTabs(
  profile: DesktopProfile,
  fallbackTeamId: string | null,
  newId: () => string = createTabId,
  isWarmTeam: (teamId: string) => boolean = () => true,
): TabsState | null {
  // The version 2 key wins; only while it holds nothing at all does the version 1 key seed it.
  const current = readItem(tabsStorageKey(profile));
  const saved = parseTabs(current ?? readItem(v1StorageKey(profile)));
  if (saved !== null) return saved;
  const legacy = readItem(`${LAST_TEAM_PREFIX}${profile.workspaceId}`);
  const teamId = legacy && isWarmTeam(legacy) ? legacy : fallbackTeamId;
  if (teamId === null || teamId === "") return null;
  const layout = readItem(VIEW_KEY) === "board" ? "board" : "list";
  return createTabsState({ kind: "team-issues", teamId, layout, peekIssueId: null }, newId());
}

/**
 * Persists synchronously, in the caller's own turn: no timer and no unmount flush, so there is no
 * later write that could land after a wipe. Returns false when nothing was written (the profile
 * was wiped, or the browser refused the write).
 */
export function saveTabs(profile: DesktopProfile, state: TabsState): boolean {
  const key = tabsStorageKey(profile);
  if (disposed.has(key)) return false;
  try {
    localStorage.setItem(key, JSON.stringify({ v: VERSION, ...state }));
    return true;
  } catch {
    return false;
  }
}

/**
 * "Sign out and remove local data": drops the profile's tabs (both key versions) and the legacy last team, and makes
 * `saveTabs` refuse every later write for it until `openTabsProfile` starts the next session.
 * Nothing writes the legacy `rumik.lastTeam` key any more (team clicks are tab actions), so the
 * removal here cannot be undone by a later click. A plain sign out never calls this: the tabs stay
 * on disk, like the replica.
 */
export function clearTabsForProfile(profile: DesktopProfile): void {
  const key = tabsStorageKey(profile);
  disposed.add(key);
  try {
    localStorage.removeItem(key);
    localStorage.removeItem(v1StorageKey(profile));
    localStorage.removeItem(`${LAST_TEAM_PREFIX}${profile.workspaceId}`);
  } catch {
    // Storage is unavailable: there is nothing on disk to wipe.
  }
}
