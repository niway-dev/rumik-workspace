import { parseLocation, type DesktopLocation } from "./desktop-location";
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

const KEY_PREFIX = "rumik.desktop.tabs:v1:";
const LAST_TEAM_PREFIX = "rumik.lastTeam:";
const VIEW_KEY = "rumik.desktop.view";
const VERSION = 1;

export function tabsStorageKey({ deploymentUrl, userId, workspaceId }: DesktopProfile): string {
  return `${KEY_PREFIX}${[deploymentUrl, userId, workspaceId].map(encodeURIComponent).join("|")}`;
}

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

function parseHistory(history: unknown, historyIndex: unknown): DesktopLocation[] | null {
  if (!Array.isArray(history) || history.length < 1 || history.length > MAX_HISTORY) return null;
  if (
    !Number.isInteger(historyIndex) ||
    (historyIndex as number) < 0 ||
    (historyIndex as number) >= history.length
  ) {
    return null;
  }
  const parsed = history.map(parseLocation);
  return parsed.every((location) => location !== null) ? (parsed as DesktopLocation[]) : null;
}

function parseTab(value: unknown): TabEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, pinned, history, historyIndex } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || typeof pinned !== "boolean") return null;
  const locations = parseHistory(history, historyIndex);
  return locations === null
    ? null
    : { id, pinned, history: locations, historyIndex: historyIndex as number };
}

function parseSnapshot(value: unknown): ClosedTabSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const { history, historyIndex, pinned, closedAt } = value as Record<string, unknown>;
  if (typeof pinned !== "boolean" || typeof closedAt !== "number" || !Number.isFinite(closedAt))
    return null;
  const locations = parseHistory(history, historyIndex);
  return locations === null
    ? null
    : { history: locations, historyIndex: historyIndex as number, pinned, closedAt };
}

/** Reads a persisted envelope; anything that breaks an invariant of `TabsState` is rejected whole. */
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
  if (v !== VERSION || !Array.isArray(tabs) || !Array.isArray(closedStack)) return null;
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
 */
export function loadTabs(
  profile: DesktopProfile,
  fallbackTeamId: string | null,
  newId: () => string = createTabId,
): TabsState | null {
  const saved = parseTabs(readItem(tabsStorageKey(profile)));
  if (saved !== null) return saved;
  const teamId = readItem(`${LAST_TEAM_PREFIX}${profile.workspaceId}`) || fallbackTeamId;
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
 * "Sign out and remove local data": drops the profile's tabs and the legacy last team, and makes
 * `saveTabs` refuse every later write for it until `openTabsProfile` starts the next session.
 * The legacy `rumik.lastTeam` key is not guarded: the single-view `DesktopShell` still writes it
 * (until Layer 2 replaces that), so a team click during the wipe can recreate it. A plain sign out never calls this:
 * the tabs stay on disk, like the replica.
 */
export function clearTabsForProfile(profile: DesktopProfile): void {
  const key = tabsStorageKey(profile);
  disposed.add(key);
  try {
    localStorage.removeItem(key);
    localStorage.removeItem(`${LAST_TEAM_PREFIX}${profile.workspaceId}`);
  } catch {
    // Storage is unavailable: there is nothing on disk to wipe.
  }
}
