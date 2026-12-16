import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslations } from "@rumik/i18n";
import { errorCopy } from "@rumik/convex-api/convex/lib/errors";
import { useRejected, useReplicaRows, useReplicaScopes, useSyncStatus } from "@rumik/sync-react";
import {
  AppShell,
  CommandMenu,
  CommandRegistryProvider,
  RumikSidebar,
  SyncFooter,
  TeamMark,
  isNewIssueKey,
  useCommandRegistry,
  type MenuShortcut,
  type SidebarSection,
} from "@rumik/web-ui";
import { AccountMenu } from "@/features/account/account-menu";
import { useServers } from "@/features/servers/servers-context";
import { agentsUrlOf, preferencesUrlOf } from "@/features/settings/agents-url";
import { AdeSettingsCard } from "@/features/settings/ade-settings-card";
import { MirrorSettingsCard } from "@/features/mirror/mirror-settings-card";
import { MirrorSyncProvider } from "@/features/mirror/mirror-sync-provider";
import { MemberPreferencesCard } from "@/features/settings/member-preferences-card";
import { SettingsPage } from "@/features/settings/settings-page";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { DesktopTabBar, TAB_PANEL_ID, tabDomId } from "@/features/tabs/desktop-tab-bar";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { LeaveBar } from "@/features/tabs/leave-bar";
import { isMac } from "@/features/tabs/native-window";
import { useDesktopShortcuts } from "@/features/tabs/use-desktop-shortcuts";
import { createTabId } from "@/features/tabs/tabs-storage";
import { ChromeTabBarSlot } from "@/features/tabs/window-chrome";
import { DesktopDocsScreen } from "@/features/docs/docs-screen";
import { MyDayScreen } from "./my-day-screen";
import { useDesktopMenuResults } from "./menu-results";
import { TeamIssuesScreen, type DraftState } from "./team-issues-screen";
import { countOpen, lookups, warmTeamsOf } from "./replica-view";

/** The sync state in the sidebar; with rejected changes it opens the shared rejected drawer. */
function DesktopSyncFooter() {
  const status = useSyncStatus();
  const { items, dismiss } = useRejected();
  return (
    <SyncFooter
      status={status}
      items={items}
      reasonOf={(item) => errorCopy(item.code, item.message)}
      onCopy={(text) => navigator.clipboard.writeText(text)}
      onDismiss={dismiss}
    />
  );
}

/** Every shortcut the desktop handles, for the command menu's list. */
function desktopShortcuts(): MenuShortcut[] {
  const mod = isMac() ? "⌘" : "Ctrl";
  return [
    { label: "Command menu", keys: [mod, "K"] },
    { label: "New issue", keys: [mod, "N"] },
    { label: "New issue (outside fields; on docs: New doc)", keys: ["C"] },
    { label: "New tab", keys: [mod, "T"] },
    { label: "Reopen the closed tab", keys: [mod, "⇧", "T"] },
    { label: "Close the tab", keys: [mod, "W"] },
    { label: "Switch to tab 1 to 8", keys: [mod, "1-8"] },
    { label: "Switch to the last tab", keys: [mod, "9"] },
    { label: "Next tab", keys: ["Ctrl", "Tab"] },
    { label: "Previous tab", keys: ["Ctrl", "⇧", "Tab"] },
    { label: "Back", keys: [mod, "["] },
    { label: "Forward", keys: [mod, "]"] },
    { label: "Settings", keys: [mod, ","] },
    { label: "Board layout (on a team's issues)", keys: ["B"] },
    { label: "List layout (on a team's issues)", keys: ["L"] },
    { label: "Submit the new issue", keys: [mod, "↵"] },
    { label: "Close", keys: ["Esc"] },
  ];
}

/** The signed-in desktop screen, inside the command registry its screens register handlers in. */
export function DesktopShell() {
  return (
    <CommandRegistryProvider>
      <DesktopShellBody />
    </CommandRegistryProvider>
  );
}

/**
 * The signed-in desktop screen: the v5 sidebar over the replica's warm teams, and the active
 * tab's screen. Only the active tab mounts (its team's issues or Settings), so an inactive tab
 * holds no editor, body reader or subscription. Where a tab is lives in the tab state; what the
 * whole workspace shares (draft mode) lives here.
 */
function DesktopShellBody() {
  const servers = useServers();
  const activeServer = servers?.profiles.find((profile) => profile.id === servers.activeServerId);
  const t = useTranslations();
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const issues = useReplicaRows("issues");
  const statuses = useReplicaRows("statuses");
  const {
    state: tabsState,
    active,
    dispatch,
    scroll,
    searchFocusTabId,
    clearSearchFocus,
  } = useDesktopTabs();
  const registry = useCommandRegistry();
  const [menuOpen, setMenuOpen] = useState(false);
  // Workspace-wide: switching tabs must never turn a member's private edits into live writes.
  const [draftMode, setDraftMode] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftMessage, setDraftMessage] = useState<DraftState["message"]>(null);
  const draft = useMemo<DraftState>(
    () => ({
      mode: draftMode,
      busy: draftBusy,
      message: draftMessage,
      setMode: setDraftMode,
      setBusy: setDraftBusy,
      setMessage: setDraftMessage,
    }),
    [draftMode, draftBusy, draftMessage],
  );

  const workspace = workspaces?.[0] ?? null;

  const warmTeams = useMemo(() => warmTeamsOf(teams, scopes?.warm), [teams, scopes]);

  const location = active?.location ?? null;
  // A team the server takes away keeps its tab, which says so, instead of the app jumping to
  // another team under the member's hands.
  const currentId = location?.kind === "team-issues" ? location.teamId : null;

  const ctx = useMemo(
    () => lookups({ statuses: statuses ?? [], labels: [], members: [] }),
    [statuses],
  );

  // The layout is the member's, not the team's: it carries over to the next team.
  const teamLocation = (id: string): DesktopLocation => ({
    kind: "team-issues",
    teamId: id,
    layout: location?.kind === "team-issues" ? location.layout : "list",
    peekIssueId: null,
  });
  // A sidebar click focuses the tab already showing the place, else moves this tab there. A
  // mod-click or a middle click is the member asking for one more tab.
  const openPlace = (place: DesktopLocation, event?: MouseEvent) =>
    event !== undefined && (event.metaKey || event.ctrlKey)
      ? dispatch({ type: "new-tab", location: place, id: createTabId() })
      : dispatch({ type: "go", location: place, id: createTabId() });
  const openInNewTab = (place: DesktopLocation, event: MouseEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
    dispatch({ type: "new-tab", location: place, id: createTabId() });
  };

  // The team the new issue goes to when no issues screen is mounted: the one on screen, else the
  // first warm team. The screen registers its handler on mount and runs the pending request.
  const newIssueTeamId = currentId ?? warmTeams[0]?.id ?? null;
  const openNewIssue = useCallback(() => {
    if (registry?.request("new-issue", { wait: newIssueTeamId !== null }) === true) return;
    if (newIssueTeamId === null) return;
    // Already on that team's issues (still loading): the request runs when its handler mounts.
    if (currentId !== null) return;
    dispatch({
      type: "go",
      location: { kind: "team-issues", teamId: newIssueTeamId, layout: "list", peekIssueId: null },
      id: createTabId(),
    });
  }, [registry, newIssueTeamId, currentId, dispatch]);
  const searchDocs = useCallback(() => {
    if (registry?.request("search-docs") === true) return;
    dispatch({
      type: "go",
      location: { kind: "docs", docId: null, tab: "editor" },
      id: createTabId(),
    });
  }, [registry, dispatch]);
  // "Create new doc" from anywhere: the docs explorer takes the request once it is mounted.
  const createDoc = useCallback(() => {
    if (registry?.request("new-doc") === true) return;
    dispatch({
      type: "go",
      location: { kind: "docs", docId: null, tab: "editor" },
      id: createTabId(),
    });
  }, [registry, dispatch]);
  const toggleCommandMenu = useCallback(() => setMenuOpen((open) => !open), []);
  useDesktopShortcuts({ openNewIssue, toggleCommandMenu });
  // `C` from any screen; the team issues screen claims it first with its own handler.
  const openNewIssueRef = useRef(openNewIssue);
  openNewIssueRef.current = openNewIssue;
  const registryRef = useRef(registry);
  registryRef.current = registry;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isNewIssueKey(event)) return;
      event.preventDefault();
      // On a docs screen `C` means New doc: the explorer registered a handler for it.
      if (registryRef.current?.request("new-doc", { wait: false }) === true) return;
      openNewIssueRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const docsPlace = (teamId?: string): DesktopLocation => ({
    kind: "docs",
    docId: null,
    tab: "editor",
    ...(teamId === undefined ? {} : { teamId }),
  });
  const docsTeamKey =
    location?.kind === "docs" && location.teamId !== undefined
      ? String(warmTeams.find((team) => team.id === location.teamId)?.data.key ?? "")
      : undefined;
  const myDay = (view: "today" | "this-week"): DesktopLocation => ({ kind: "my-day", view });
  const sections: SidebarSection[] = [
    {
      items: [
        {
          label: t("myDay.today"),
          selected: location?.kind === "my-day" && location.view === "today",
          onClick: (event) => openPlace(myDay("today"), event),
          onAuxClick: (event) => openInNewTab(myDay("today"), event),
        },
        {
          label: t("myDay.thisWeek"),
          selected: location?.kind === "my-day" && location.view === "this-week",
          onClick: (event) => openPlace(myDay("this-week"), event),
          onAuxClick: (event) => openInNewTab(myDay("this-week"), event),
        },
      ],
    },
    {
      label: "My teams",
      items: warmTeams.map((team) => {
        const open = countOpen(
          (issues ?? []).filter((row) => row.scopeKey === `team:${team.id}`),
          ctx.statusesById,
        );
        return {
          label: String(team.data.name ?? team.id),
          icon: <TeamMark teamKey={String(team.data.key ?? "")} open={open > 0} />,
          count: open,
          selected: team.id === currentId,
          onClick: (event) => openPlace(teamLocation(team.id), event),
          onAuxClick: (event) => openInNewTab(teamLocation(team.id), event),
        };
      }),
    },
    {
      items: [
        {
          label: "Workspace Docs",
          selected: location?.kind === "docs" && location.teamId === undefined,
          onClick: (event) => openPlace(docsPlace(), event),
          onAuxClick: (event) => openInNewTab(docsPlace(), event),
        },
        // A team's Docs is one flat entry per team, as on the web: the explorer shows that team.
        ...warmTeams.map((team): SidebarSection["items"][number] => ({
          label: `${String(team.data.key ?? team.id)} Docs`,
          selected: location?.kind === "docs" && location.teamId === team.id,
          onClick: (event) => openPlace(docsPlace(team.id), event),
          onAuxClick: (event) => openInNewTab(docsPlace(team.id), event),
        })),
      ],
    },
    {
      // Its own section: the team entries above arrive after the first render, and an item's key
      // includes its position, so Settings after them would be remounted under a click.
      items: [
        {
          label: t("settings.title"),
          selected: location?.kind === "settings",
          onClick: (event) => openPlace({ kind: "settings" }, event),
          onAuxClick: (event) => openInNewTab({ kind: "settings" }, event),
        },
      ],
    },
  ];

  return (
    <MirrorSyncProvider>
      <ChromeTabBarSlot present={tabsState !== null}>
        <DesktopTabBar />
      </ChromeTabBarSlot>
      <AppShell
        fill
        // Docs swaps the global sidebar for its own Docs Explorer, which the screen renders.
        sidebar={
          location?.kind === "docs" ? null : (
            <RumikSidebar
              workspaceName={
                typeof workspace?.data.name === "string" ? workspace.data.name : "Workspace"
              }
              sections={sections}
              onCompose={openNewIssue}
              footer={
                <>
                  <DesktopSyncFooter />
                  <AccountMenu />
                </>
              }
            />
          )
        }
      >
        <CommandMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          commands={[
            { id: "new-issue", label: "Create new issue", keys: ["C"], run: openNewIssue },
            { id: "new-doc", label: "Create new doc", run: createDoc },
            { id: "search-docs", label: "Search documents", run: searchDocs },
          ]}
          shortcuts={desktopShortcuts()}
          useResults={useDesktopMenuResults}
        />
        <LeaveBar />
        <div
          id={TAB_PANEL_ID}
          role="tabpanel"
          aria-labelledby={active === null ? undefined : tabDomId(active.tab.id)}
          style={{
            display: "flex",
            flex: "1 1 0",
            flexDirection: "column",
            minHeight: 0,
            minWidth: 0,
          }}
        >
          {scopes === undefined || teams === undefined ? null : location?.kind === "settings" ? (
            <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0 }}>
              <SettingsPage
                agentsUrl={agentsUrlOf(
                  activeServer?.webUrl ?? import.meta.env.VITE_WEB_URL,
                  typeof workspace?.data.slug === "string" ? workspace.data.slug : null,
                )}
              />
              <MemberPreferencesCard
                githubUrl={preferencesUrlOf(
                  activeServer?.webUrl ?? import.meta.env.VITE_WEB_URL,
                  typeof workspace?.data.slug === "string" ? workspace.data.slug : null,
                )}
              />
              <AdeSettingsCard />
              <MirrorSettingsCard />
            </div>
          ) : location?.kind === "docs" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>
                The workspace is not available right now. Docs need it.
              </p>
            ) : (
              <DesktopDocsScreen
                key={active?.tab.id}
                workspaceId={workspace.id}
                {...(location.teamId === undefined ? {} : { teamId: location.teamId })}
                {...(docsTeamKey === undefined ? {} : { teamKey: docsTeamKey })}
                location={location}
                onNavigate={(next) =>
                  dispatch({
                    type: "go",
                    location: {
                      kind: "docs",
                      ...(location.teamId === undefined ? {} : { teamId: location.teamId }),
                      ...next,
                    },
                    id: createTabId(),
                  })
                }
                onOpenAgents={() => openPlace({ kind: "settings" })}
                onOpenIssue={(teamId, issueId) =>
                  dispatch({
                    type: "go",
                    location: { kind: "team-issues", teamId, layout: "list", peekIssueId: issueId },
                    id: createTabId(),
                  })
                }
                onBack={() => openPlace(myDay("today"))}
              />
            )
          ) : location?.kind === "my-day" ? (
            <MyDayScreen
              key={location.view}
              view={location.view}
              onOpenIssue={(teamId, issueId) =>
                dispatch({
                  type: "go",
                  location: { kind: "team-issues", teamId, layout: "list", peekIssueId: issueId },
                  id: createTabId(),
                })
              }
            />
          ) : active !== null && location?.kind === "team-issues" ? (
            <TeamIssuesScreen
              key={`${active.tab.id}|${location.teamId}`}
              tabId={active.tab.id}
              teamId={location.teamId}
              layout={location.layout}
              peekId={location.peekIssueId}
              view={location.view}
              onLayoutChange={(layout) =>
                dispatch({ type: "replace", location: { ...location, layout } })
              }
              onViewChange={(view) => {
                // All issues is the absence of the key, so one place has one location.
                const { view: _current, ...rest } = location;
                dispatch({
                  type: "replace",
                  location: view === undefined ? rest : { ...rest, view },
                });
              }}
              onPeekChange={(peekIssueId) =>
                dispatch({ type: "replace", location: { ...location, peekIssueId } })
              }
              onFocusIssue={(issueId) =>
                dispatch({
                  type: "go",
                  location: { ...location, peekIssueId: issueId },
                  id: createTabId(),
                })
              }
              onOpenIssueInNewTab={(issueId) =>
                dispatch({
                  type: "new-tab",
                  location: { ...location, peekIssueId: issueId },
                  id: createTabId(),
                })
              }
              scroll={scroll}
              workspace={workspace}
              draftState={draft}
              focusSearch={searchFocusTabId === active.tab.id}
              onSearchFocused={() => clearSearchFocus(active.tab.id)}
            />
          ) : warmTeams.length === 0 ? (
            <p style={{ margin: 0, padding: 24 }}>You are not in any team yet.</p>
          ) : null}
        </div>
      </AppShell>
    </MirrorSyncProvider>
  );
}
