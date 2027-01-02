import { rootKey, dedupKey, sameLocation, type DesktopLocation } from "./desktop-location";

/** A tab's back/forward stack never grows past this; the oldest entry goes first. */
export const MAX_HISTORY = 50;
/** The most tabs one window holds. A 21st is refused, never made room for by closing another. */
export const MAX_TABS = 20;
/** How many closed tabs "reopen last closed" remembers. */
export const MAX_CLOSED = 20;

export type TabEntry = {
  id: string;
  pinned: boolean;
  /** This tab's own back/forward stack, never shared with another tab. */
  history: DesktopLocation[];
  historyIndex: number;
};

export type ClosedTabSnapshot = {
  history: DesktopLocation[];
  historyIndex: number;
  pinned: boolean;
  closedAt: number;
};

export type TabsState = {
  /** Invariants: pinned tabs come first; there is always at least one tab; ids are unique. */
  tabs: TabEntry[];
  activeTabId: string;
  /** Oldest first: the last entry is the next tab to reopen. */
  closedStack: ClosedTabSnapshot[];
};

/**
 * Every action is plain data: new ids and the clock come in on the action, so the reducer stays
 * pure. An action that cannot apply (a refused open, an unknown tab) returns the same state
 * object, which is how callers tell "nothing happened" without comparing.
 */
export type TabsAction =
  /**
   * A click inside the window (rail, panel, search, a link between an issue and a doc): moves the
   * active tab, like a link in a browser, so Back always returns to where the click was made. It
   * never jumps to another tab that shows the same place. Settings with no page keeps the page.
   */
  | { type: "go"; location: DesktopLocation; id: string }
  /**
   * A request from outside the window's navigation (the tray, a `rumik://` link, the recorder):
   * focus the tab already showing the place, else navigate the active tab.
   */
  | { type: "focus"; location: DesktopLocation; id: string }
  /** Move the active tab. A pinned tab never leaves its root: that opens (or focuses) another tab. */
  | { type: "navigate"; location: DesktopLocation; id: string }
  /**
   * Rewrite the active tab's current entry without a history entry: a layout change, or turning a
   * no-team Issues tab into a team's Issues. A pinned tab never leaves its root.
   */
  | { type: "replace"; location: DesktopLocation }
  /**
   * Open or close an issue on the active tab's team screen. Opening one is a history step; `step`
   * (previous and next in the list) rewrites the entry, so Back leaves the walk in one go. Closing
   * goes back when the entry before is the same screen with no issue, so Forward opens it again.
   */
  | { type: "peek"; issueId: string | null; step?: boolean }
  /** Mod-click, middle-click and the new-tab shortcut: always a new tab, never deduplicated. */
  | { type: "new-tab"; location: DesktopLocation; id: string; activate?: boolean }
  | { type: "duplicate"; tabId: string; id: string }
  | { type: "activate"; tabId: string }
  /** `unpin` is "Unpin & close": a pinned tab otherwise refuses to close. */
  | { type: "close"; tabId: string; now: number; unpin?: boolean }
  | { type: "close-others"; tabId: string; now: number }
  | { type: "reopen"; id: string }
  | { type: "pin"; tabId: string }
  | { type: "unpin"; tabId: string }
  | { type: "reorder"; tabId: string; toIndex: number }
  | { type: "back" }
  | { type: "forward" };

export function createTabsState(location: DesktopLocation, id: string): TabsState {
  return {
    tabs: [{ id, pinned: false, history: [location], historyIndex: 0 }],
    activeTabId: id,
    closedStack: [],
  };
}

export const currentLocation = (tab: TabEntry): DesktopLocation => tab.history[tab.historyIndex]!;
export const pinnedCount = (state: TabsState) => state.tabs.filter((tab) => tab.pinned).length;
export const isAtTabCap = (state: TabsState) => state.tabs.length >= MAX_TABS;
export const canGoBack = (tab: TabEntry) => tab.historyIndex > 0;
export const canGoForward = (tab: TabEntry) => tab.historyIndex < tab.history.length - 1;

export function activeTab(state: TabsState): TabEntry {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0]!;
}

const find = (state: TabsState, id: string) => state.tabs.find((tab) => tab.id === id);
const indexOf = (state: TabsState, id: string) => state.tabs.findIndex((tab) => tab.id === id);

/** Opens right after `afterId`, or right after the pins when that tab is pinned. */
function insertNew(
  state: TabsState,
  tab: TabEntry,
  activate: boolean,
  afterId: string = state.activeTabId,
): TabsState {
  if (isAtTabCap(state) || find(state, tab.id) !== undefined) return state;
  const after = find(state, afterId);
  const at =
    after === undefined || after.pinned || tab.pinned
      ? pinnedCount(state)
      : indexOf(state, afterId) + 1;
  const tabs = [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)];
  return { ...state, tabs, activeTabId: activate ? tab.id : state.activeTabId };
}

const freshTab = (id: string, location: DesktopLocation): TabEntry => ({
  id,
  pinned: false,
  history: [location],
  historyIndex: 0,
});

function withTab(state: TabsState, tab: TabEntry): TabsState {
  return {
    ...state,
    tabs: state.tabs.map((candidate) => (candidate.id === tab.id ? tab : candidate)),
  };
}

function activate(state: TabsState, id: string): TabsState {
  return state.activeTabId === id || find(state, id) === undefined
    ? state
    : { ...state, activeTabId: id };
}

function focusMatch(state: TabsState, location: DesktopLocation): TabsState | null {
  const key = dedupKey(location);
  const match = state.tabs.find((tab) => dedupKey(currentLocation(tab)) === key);
  return match === undefined ? null : activate(state, match.id);
}

/**
 * Focuses the tab already showing the place. Settings is one place with pages, so that tab also
 * moves to the page asked for; asking for no page only focuses it.
 */
function focusPlace(state: TabsState, location: DesktopLocation, id: string): TabsState | null {
  if (location.kind !== "settings") return focusMatch(state, location);
  const onSettings = currentLocation(activeTab(state)).kind === "settings";
  const focused = onSettings ? state : focusMatch(state, location);
  if (focused === null || location.page === undefined) return focused;
  return navigate(focused, location, id);
}

function navigate(state: TabsState, location: DesktopLocation, id: string): TabsState {
  const tab = activeTab(state);
  const here = currentLocation(tab);
  if (sameLocation(here, location)) return state;
  if (tab.pinned && rootKey(here) !== rootKey(location)) {
    return focusPlace(state, location, id) ?? insertNew(state, freshTab(id, location), true);
  }
  const kept = [...tab.history.slice(0, tab.historyIndex + 1), location];
  const history = kept.length > MAX_HISTORY ? kept.slice(kept.length - MAX_HISTORY) : kept;
  return withTab(state, { ...tab, history, historyIndex: history.length - 1 });
}

function go(state: TabsState, location: DesktopLocation, id: string): TabsState {
  const asksNoPage = location.kind === "settings" && location.page === undefined;
  if (asksNoPage && currentLocation(activeTab(state)).kind === "settings") return state;
  return navigate(state, location, id);
}

function replaceCurrent(state: TabsState, location: DesktopLocation): TabsState {
  const tab = activeTab(state);
  const history = tab.history.map((entry, index) =>
    index === tab.historyIndex ? location : entry,
  );
  return withTab(state, { ...tab, history });
}

function peek(state: TabsState, issueId: string | null, stepping: boolean): TabsState {
  const tab = activeTab(state);
  const here = currentLocation(tab);
  if (here.kind !== "team-issues" || here.peekIssueId === issueId) return state;
  const location: DesktopLocation = { ...here, peekIssueId: issueId };
  // The same team is the same root, so this never leaves a pinned tab and needs no new id.
  if (issueId !== null && !stepping) return navigate(state, location, tab.id);
  const before = tab.history[tab.historyIndex - 1];
  if (issueId === null && before !== undefined && sameLocation(before, location))
    return step(state, -1);
  return replaceCurrent(state, location);
}

function snapshot(tab: TabEntry, now: number): ClosedTabSnapshot {
  return {
    history: tab.history,
    historyIndex: tab.historyIndex,
    pinned: tab.pinned,
    closedAt: now,
  };
}

const remember = (stack: ClosedTabSnapshot[], added: ClosedTabSnapshot[]) =>
  [...stack, ...added].slice(-MAX_CLOSED);

function close(state: TabsState, tabId: string, now: number, unpin: boolean): TabsState {
  const index = indexOf(state, tabId);
  if (index === -1 || state.tabs.length === 1) return state;
  const tab = state.tabs[index]!;
  if (tab.pinned && !unpin) return state;
  const tabs = state.tabs.filter((candidate) => candidate.id !== tabId);
  // Focus lands on the previous tab, or on the next one when the first tab closes.
  const next = tabs[Math.max(index - 1, 0)]!;
  return {
    tabs,
    activeTabId: state.activeTabId === tabId ? next.id : state.activeTabId,
    closedStack: remember(state.closedStack, [snapshot(tab, now)]),
  };
}

function closeOthers(state: TabsState, tabId: string, now: number): TabsState {
  if (find(state, tabId) === undefined) return state;
  const closing = state.tabs.filter((tab) => tab.id !== tabId && !tab.pinned);
  if (closing.length === 0) return state;
  return {
    tabs: state.tabs.filter((tab) => tab.id === tabId || tab.pinned),
    activeTabId: tabId,
    closedStack: remember(
      state.closedStack,
      closing.map((tab) => snapshot(tab, now)),
    ),
  };
}

function reopen(state: TabsState, id: string): TabsState {
  const last = state.closedStack.at(-1);
  if (last === undefined) return state;
  const opened = insertNew(
    state,
    { id, pinned: last.pinned, history: last.history, historyIndex: last.historyIndex },
    true,
  );
  // A refused open keeps the snapshot: freeing a slot lets the next try succeed.
  return opened === state ? state : { ...opened, closedStack: state.closedStack.slice(0, -1) };
}

function pin(state: TabsState, tabId: string): TabsState {
  const tab = find(state, tabId);
  if (tab === undefined || tab.pinned) return state;
  // A pin is the place it was made at: its history restarts there, so back never walks off its team.
  const pinned: TabEntry = {
    id: tab.id,
    pinned: true,
    history: [currentLocation(tab)],
    historyIndex: 0,
  };
  const rest = state.tabs.filter((candidate) => candidate.id !== tabId);
  const at = pinnedCount(state);
  return { ...state, tabs: [...rest.slice(0, at), pinned, ...rest.slice(at)] };
}

function unpin(state: TabsState, tabId: string): TabsState {
  const tab = find(state, tabId);
  if (tab === undefined || !tab.pinned) return state;
  const rest = state.tabs.filter((candidate) => candidate.id !== tabId);
  const at = pinnedCount(state) - 1;
  return { ...state, tabs: [...rest.slice(0, at), { ...tab, pinned: false }, ...rest.slice(at)] };
}

function reorder(state: TabsState, tabId: string, toIndex: number): TabsState {
  const from = indexOf(state, tabId);
  // A NaN or infinite index (a drag with no drop target) would splice at 0, ahead of the pins.
  if (from === -1 || !Number.isFinite(toIndex)) return state;
  const pins = pinnedCount(state);
  const [low, high] = state.tabs[from]!.pinned ? [0, pins - 1] : [pins, state.tabs.length - 1];
  const to = Math.min(Math.max(toIndex, low), high);
  if (to === from) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  tabs.splice(to, 0, moved!);
  return { ...state, tabs };
}

function step(state: TabsState, by: 1 | -1): TabsState {
  const tab = activeTab(state);
  const historyIndex = tab.historyIndex + by;
  if (historyIndex < 0 || historyIndex >= tab.history.length) return state;
  return withTab(state, { ...tab, historyIndex });
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case "go":
      return go(state, action.location, action.id);
    case "focus":
      return (
        focusPlace(state, action.location, action.id) ?? navigate(state, action.location, action.id)
      );
    case "navigate":
      return navigate(state, action.location, action.id);
    case "replace": {
      const tab = activeTab(state);
      const here = currentLocation(tab);
      if (sameLocation(here, action.location)) return state;
      // The no-team Issues place is a placeholder, so even a pinned tab may leave it.
      const keepsRoot = tab.pinned && here.kind !== "issues-empty";
      if (keepsRoot && rootKey(here) !== rootKey(action.location)) return state;
      return replaceCurrent(state, action.location);
    }
    case "peek":
      return peek(state, action.issueId, action.step ?? false);
    case "new-tab":
      return insertNew(state, freshTab(action.id, action.location), action.activate ?? true);
    case "duplicate": {
      const source = find(state, action.tabId);
      if (source === undefined) return state;
      return insertNew(state, freshTab(action.id, currentLocation(source)), true, source.id);
    }
    case "activate":
      return activate(state, action.tabId);
    case "close":
      return close(state, action.tabId, action.now, action.unpin ?? false);
    case "close-others":
      return closeOthers(state, action.tabId, action.now);
    case "reopen":
      return reopen(state, action.id);
    case "pin":
      return pin(state, action.tabId);
    case "unpin":
      return unpin(state, action.tabId);
    case "reorder":
      return reorder(state, action.tabId, action.toIndex);
    case "back":
      return step(state, -1);
    case "forward":
      return step(state, 1);
  }
}
