import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useReplicaRows, useReplicaScopes } from "@rumik/sync-react";
import { warmTeamsOf } from "@/features/issues/replica-view";
import { useDesktopProfile } from "@/features/sync/desktop-sync-provider";
import type { DesktopLocation } from "./desktop-location";
import { createTabDirtyRegistry, type TabDirtyRegistry } from "./tab-dirty-registry";
import { tabDomId } from "./tab-dom";
import { tabTitleState } from "./tab-title";
import {
  activeTab,
  currentLocation,
  tabsReducer,
  type TabEntry,
  type TabsAction,
  type TabsState,
} from "./tabs-reducer";
import {
  createTabId,
  loadTabs,
  saveTabs,
  tabsStorageKey,
  type DesktopProfile,
} from "./tabs-storage";

/** Where a tab's scrollable list or board was last scrolled. In memory only, never persisted. */
export type ScrollPosition = { top: number; left: number };

export type TabScroll = {
  /** Where the tab was scrolled in that team; another team (or none yet) starts at the top. */
  get(tabId: string, teamId: string): ScrollPosition;
  /** Updates the given axes only: the list keeps `top`, the board keeps `left`. */
  set(tabId: string, teamId: string, position: Partial<ScrollPosition>): void;
};

/** A navigation held back because an editor holds text that could not be saved. */
export type PendingLeave = {
  /** "Discard & leave": completes the navigation and drops the unsaved text. */
  confirm(): void;
  /** "Stay": cancels the navigation; the editor and its text stay as they were. */
  cancel(): void;
};

export type DesktopTabsApi = {
  /** `null` until a team is known to seed the first tab with. */
  state: TabsState | null;
  active: { tab: TabEntry; location: DesktopLocation } | null;
  /**
   * Applies a tab action and persists it in the same turn. An action that would unmount an editor
   * holding unsaved text first flushes it, and holds back (`pendingLeave`) if that cannot save.
   */
  dispatch(action: TabsAction): void;
  /** Runs `proceed` once the dirty guard allows it: the close-tab shortcut will call this before hiding to the tray. */
  runGuarded(proceed: () => void): void;
  pendingLeave: PendingLeave | null;
  dirty: TabDirtyRegistry;
  scroll: TabScroll;
  /** Live titles by tab id, derived from the replica on every change. */
  titles: ReadonlyMap<string, string>;
  /** Ids of the tabs whose team the member lost or never had (their title is a placeholder). */
  lostTabs: ReadonlySet<string>;
  /**
   * The tab whose header search should take focus once it is on screen: the new-tab shortcut asks
   * for it before the tab exists (a guarded switch commits later), and the screen clears it when
   * it has focused the box.
   */
  searchFocusTabId: string | null;
  requestSearchFocus(tabId: string): void;
  /** Clears the request, unless a newer one for another tab has replaced it. */
  clearSearchFocus(tabId: string): void;
  /**
   * After a close, focus moves to `next` once `closed` is really gone: a close held by the dirty
   * guard may not be yet. Arm it just before dispatching the close; any other action, or the
   * member choosing "Stay", disarms it, so a later close from elsewhere never pulls focus.
   */
  focusAfterClose: { arm(closed: string, next: string): void; disarm(): void };
};

const DesktopTabsContext = createContext<DesktopTabsApi | null>(null);

export function useDesktopTabs(): DesktopTabsApi {
  const api = useContext(DesktopTabsContext);
  if (api === null) throw new Error("useDesktopTabs needs a DesktopTabsProvider");
  return api;
}

/**
 * The registry an editor reports to, or `null` outside a provider (an editor rendered alone, as a
 * component test does), where there is no tab to guard.
 */
export function useTabDirtyRegistry(): TabDirtyRegistry | null {
  return useContext(DesktopTabsContext)?.dirty ?? null;
}

/** `true` while the mounted description editor holds unsaved text: the tab's dirty dot. */
export function useTabsDirty(): boolean {
  const { dirty } = useDesktopTabs();
  return useSyncExternalStore(dirty.subscribe, dirty.isDirty);
}

/** The editor is the active tab's, so it unmounts when the active tab, team or peeked issue changes. */
const editorKey = (location: DesktopLocation) =>
  location.kind === "team-issues"
    ? `${location.teamId}|${location.peekIssueId}`
    : location.kind === "docs"
      ? `docs|${location.docId}|${location.tab}`
      : location.kind;

/** The `view` field of a location, or nothing: a tab on All issues carries no key at all. */
const viewOf = (view: string | undefined) => (view === undefined ? {} : { view });

/**
 * A `replace` carries the whole location it was built from. Re-applied later, only the fields it
 * changed (layout, peek, view) are laid over the location current at commit time.
 */
function rebase(
  action: TabsAction,
  built: DesktopLocation,
  latest: { current: TabsState | null },
): TabsAction {
  if (action.type !== "replace" || latest.current === null) return action;
  const now = currentLocation(activeTab(latest.current));
  const next = action.location;
  if (built.kind !== "team-issues" || next.kind !== "team-issues" || now.kind !== "team-issues")
    return action;
  const { view: _nowView, ...nowWithoutView } = now;
  return {
    type: "replace",
    location: {
      ...nowWithoutView,
      layout: next.layout !== built.layout ? next.layout : now.layout,
      peekIssueId: next.peekIssueId !== built.peekIssueId ? next.peekIssueId : now.peekIssueId,
      ...viewOf(next.view !== built.view ? next.view : now.view),
    },
  };
}

function unmountsEditor(before: TabsState, after: TabsState): boolean {
  if (before.activeTabId !== after.activeTabId) return true;
  return (
    editorKey(currentLocation(activeTab(before))) !== editorKey(currentLocation(activeTab(after)))
  );
}

/**
 * The tab state of one profile over the single replica. Keyed by the profile, so another profile
 * always starts from its own saved tabs.
 */
export function DesktopTabsProvider({ children }: { children: ReactNode }) {
  const profile = useDesktopProfile();
  return (
    <ProfileTabs key={tabsStorageKey(profile)} profile={profile}>
      {children}
    </ProfileTabs>
  );
}

function ProfileTabs({ profile, children }: { profile: DesktopProfile; children: ReactNode }) {
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const issues = useReplicaRows("issues");
  const views = useReplicaRows("views");
  const docs = useReplicaRows("docs");

  const warmTeams = useMemo(() => warmTeamsOf(teams, scopes?.warm), [teams, scopes]);
  const firstWarmTeam = warmTeams[0]?.id ?? null;
  // Opening waits for the access state, as the single-view shell did: a stored team is only
  // honoured while it is warm, and that is not known before the scopes are.
  const known = scopes !== undefined && teams !== undefined;

  const [state, setState] = useState<TabsState | null>(null);
  // The latest committed state, so two actions in one turn compose and a guarded action that
  // resumes later is applied to what is on screen then, not to a stale render.
  const latest = useRef<TabsState | null>(null);

  // Saved tabs open as they are; with none saved, the first tab is seeded from the legacy last
  // team or the first warm team, and waits for one when there is none yet.
  useEffect(() => {
    if (latest.current !== null || !known) return;
    const warmIds = new Set(warmTeams.map((team) => team.id));
    const loaded = loadTabs(profile, firstWarmTeam, createTabId, (teamId) => warmIds.has(teamId));
    if (loaded === null) return;
    latest.current = loaded;
    setState(loaded);
  }, [profile, known, warmTeams, firstWarmTeam]);

  const commit = useCallback(
    (action: TabsAction) => {
      const before = latest.current;
      if (before === null) return;
      const after = tabsReducer(before, action);
      if (after === before) return;
      latest.current = after;
      setState(after);
      // No timer and no unmount effect. A guarded action commits after its flush, which
      // `request` cancels when the provider unmounts, and `saveTabs` refuses a wiped profile.
      saveTabs(profile, after);
    },
    [profile],
  );

  const [searchFocusTabId, setSearchFocusTabId] = useState<string | null>(null);
  const requestSearchFocus = useCallback((tabId: string) => setSearchFocusTabId(tabId), []);
  const clearSearchFocus = useCallback(
    (tabId: string) => setSearchFocusTabId((current) => (current === tabId ? null : current)),
    [],
  );
  const closeFocus = useRef<{ closed: string; next: string } | null>(null);
  const focusAfterClose = useMemo(
    () => ({
      arm: (closed: string, next: string) => {
        closeFocus.current = { closed, next };
      },
      disarm: () => {
        closeFocus.current = null;
      },
    }),
    [],
  );
  useEffect(() => {
    const waiting = closeFocus.current;
    if (waiting === null || state === null) return;
    if (state.tabs.some((tab) => tab.id === waiting.closed)) return;
    closeFocus.current = null;
    document.getElementById(tabDomId(waiting.next))?.focus();
  }, [state]);

  const dirty = useMemo(createTabDirtyRegistry, []);
  const [held, setHeld] = useState<{ proceed: () => void } | null>(null);
  const request = useRef(0);
  // A guard still waiting on a flush when the provider goes away (sign-out, another profile) must
  // not commit later: that write could recreate tabs a wipe just removed.
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  const runGuarded = useCallback(
    (proceed: () => void) => {
      // A newer request replaces whatever was waiting for an answer or for the member's choice.
      const mine = ++request.current;
      setHeld(null);
      if (!dirty.isDirty()) {
        proceed();
        return;
      }
      void dirty.flushAll().then((result) => {
        if (mine !== request.current) return;
        if (result === "blocked") setHeld({ proceed });
        else proceed();
      });
    },
    [dirty],
  );

  const dispatch = useCallback(
    (action: TabsAction) => {
      const before = latest.current;
      if (before === null) return;
      if (action.type !== "close") closeFocus.current = null;
      const after = tabsReducer(before, action);
      if (after === before) return;
      if (unmountsEditor(before, after)) {
        // The action was built from the render where the member clicked. Held behind a flush or the
        // leave bar, an unguarded change (a layout toggle) can land first, so a `replace` commits
        // only the fields it changes, over whatever is on screen then.
        runGuarded(() => commit(rebase(action, currentLocation(activeTab(before)), latest)));
      } else commit(action);
    },
    [commit, runGuarded],
  );

  // The held navigation is dropped once the text it protected is gone (a reload, a save that
  // worked): the member then sees the editor as it is and can repeat the step.
  useEffect(() => {
    if (held === null) return;
    return dirty.subscribe(() => {
      if (!dirty.isDirty()) {
        closeFocus.current = null;
        setHeld(null);
      }
    });
  }, [held, dirty]);

  const pendingLeave = useMemo<PendingLeave | null>(
    () =>
      held === null
        ? null
        : {
            confirm: () => {
              setHeld(null);
              held.proceed();
            },
            cancel: () => {
              closeFocus.current = null;
              setHeld(null);
            },
          },
    [held],
  );

  const positions = useRef(new Map<string, ScrollPosition & { teamId: string }>());
  const scroll = useMemo<TabScroll>(() => {
    const read = (tabId: string, teamId: string) => {
      const saved = positions.current.get(tabId);
      return saved !== undefined && saved.teamId === teamId ? saved : { top: 0, left: 0, teamId };
    };
    return {
      get: (tabId, teamId) => read(tabId, teamId),
      set: (tabId, teamId, position) =>
        positions.current.set(tabId, { ...read(tabId, teamId), ...position }),
    };
  }, []);
  // A closed tab's position is not kept: a reopened tab gets a new id and starts at the top.
  useEffect(() => {
    const open = new Set(state?.tabs.map((tab) => tab.id));
    for (const id of positions.current.keys()) if (!open.has(id)) positions.current.delete(id);
  }, [state]);

  const warm = useMemo(() => (scopes === undefined ? undefined : new Set(scopes.warm)), [scopes]);
  const { titles, lostTabs } = useMemo(() => {
    const rows = {
      workspace: workspaces?.[0] ?? null,
      teams: teams ?? [],
      issues: issues ?? [],
      views: views ?? [],
      docs: docs ?? [],
      warm,
    };
    const states = (state?.tabs ?? []).map(
      (tab) => [tab.id, tabTitleState(currentLocation(tab), rows)] as const,
    );
    return {
      titles: new Map(states.map(([id, entry]) => [id, entry.title] as const)),
      lostTabs: new Set(states.filter(([, entry]) => entry.lost).map(([id]) => id)),
    };
  }, [state, workspaces, teams, issues, views, docs, warm]);

  const api = useMemo<DesktopTabsApi>(
    () => ({
      state,
      active:
        state === null
          ? null
          : { tab: activeTab(state), location: currentLocation(activeTab(state)) },
      dispatch,
      runGuarded,
      pendingLeave,
      dirty,
      scroll,
      titles,
      lostTabs,
      searchFocusTabId,
      requestSearchFocus,
      clearSearchFocus,
      focusAfterClose,
    }),
    [
      state,
      dispatch,
      runGuarded,
      pendingLeave,
      dirty,
      scroll,
      titles,
      lostTabs,
      searchFocusTabId,
      requestSearchFocus,
      clearSearchFocus,
      focusAfterClose,
    ],
  );

  return <DesktopTabsContext.Provider value={api}>{children}</DesktopTabsContext.Provider>;
}
