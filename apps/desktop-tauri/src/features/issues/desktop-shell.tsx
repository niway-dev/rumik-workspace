import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { errorCopy } from "@rumik/convex-api/convex/lib/errors";
import { useTranslations } from "@rumik/i18n";
import {
  useOpenChangeset,
  useRejected,
  useReplicaRows,
  useReplicaScopes,
  useSyncStatus,
} from "@rumik/sync-react";
import {
  AppShell,
  CommandMenu,
  CommandRegistryProvider,
  RumikSidebar,
  RumikSidebarBody,
  RumikSidebarFooter,
  RumikSidebarHeader,
  RumikSidebarNav,
  RumikSidebarSearch,
  RumikMark,
  RumikSidebarThemeToggle,
  Skeleton,
  SyncFooter,
  buildWorkspaceNav,
  isNewIssueKey,
  useCommandRegistry,
  type MenuShortcut,
  type NavResolver,
  type NavTarget,
} from "@rumik/web-ui";
import { openExternalUrl } from "@/lib/open-external-url";
import { WorkspaceAccountSwitcher } from "@/features/account/account-menu";
import { useServers } from "@/features/servers/servers-context";
import { useSettings } from "@/app/settings-context";
import { agentsUrlOf, preferencesUrlOf, teamSettingsUrlOf } from "@/features/settings/agents-url";
import { DesktopMembersSettings } from "@/features/directory/desktop-members-settings";
import { DesktopTeamPage } from "@/features/directory/desktop-team-page";
import { DesktopWorkspacePage } from "@/features/directory/desktop-workspace-page";
import { AdeSettingsCard } from "@/features/settings/ade-settings-card";
import { AiProvidersCard } from "@/features/settings/ai-providers-card";
import { DictationSettingsCard } from "@/features/settings/dictation-settings-card";
import { ShortcutsSettingsCard } from "@/features/settings/shortcuts-settings-card";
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
import { useNoteActionRequests } from "@/features/notes/note-action-bus";
import { DesktopDictationProvider } from "@/features/notes/dictation/desktop-dictation-provider";
import { DictationIndicator } from "@/features/notes/dictation/dictation-indicator";
import { useRecordAction } from "@/features/notes/dictation/use-record-action";
import { DesktopNotesScreen } from "@/features/notes/notes-screen";
import { DesktopHomeScreen } from "@/features/home/desktop-home-screen";
import { DesktopSprintsScreen } from "@/features/sprints/desktop-sprints-screen";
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
      <DesktopDictationProvider>
        <DesktopShellBody />
      </DesktopDictationProvider>
    </CommandRegistryProvider>
  );
}

/** The canvas while the replica's first download runs: a title bar and a few rows. */
const loadingStyles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "8px", padding: "14px 16px" },
  title: { height: "22px", marginBottom: "10px", width: "220px" },
  row: { height: "34px", width: "100%" },
});

function ShellLoading() {
  return (
    <div
      aria-label="Loading workspace"
      aria-busy
      role="status"
      {...stylex.props(loadingStyles.root)}
    >
      <Skeleton style={loadingStyles.title} />
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <Skeleton key={index} style={loadingStyles.row} />
      ))}
    </div>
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

  // First launch: the replica has no access state yet, or is still downloading the workspace (its
  // teams). That is loading, never "no teams": the canvas shows skeletons, not a blank screen or
  // the empty message.
  const shellLoading = scopes === undefined || teams === undefined || !scopes.ready.includes("ws");

  const location = active?.location ?? null;
  // A team the server takes away keeps its tab, which says so, instead of the app jumping to
  // another team under the member's hands.
  const currentId = location?.kind === "team-issues" ? location.teamId : null;

  const ctx = useMemo(
    () => lookups({ statuses: statuses ?? [], labels: [], members: [] }),
    [statuses],
  );

  // The layout is the member's, not the team's: it carries over to the next team.
  const teamLocation = (id: string, peekIssueId: string | null = null): DesktopLocation => ({
    kind: "team-issues",
    teamId: id,
    layout: location?.kind === "team-issues" ? location.layout : "list",
    peekIssueId,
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
  // "Create new note" from anywhere: the Notes screen takes the request once it is mounted.
  const createNote = useCallback(() => {
    if (registry?.request("new-note") === true) return;
    dispatch({ type: "go", location: { kind: "notes", noteId: null }, id: createTabId() });
  }, [registry, dispatch]);
  const openNotes = useCallback(() => {
    dispatch({ type: "go", location: { kind: "notes", noteId: null }, id: createTabId() });
  }, [dispatch]);
  // "Record" from anywhere: the Notes screen creates the note and starts dictating into it.
  const recordNote = useCallback(() => {
    if (registry?.request("record-note") === true) return;
    dispatch({ type: "go", location: { kind: "notes", noteId: null }, id: createTabId() });
  }, [registry, dispatch]);
  // Dictation is opt-in: while it is off (the default) `record` opens a new note, as before, and
  // says so; the microphone is never touched without the setting and a press.
  const toggleRecord = useRecordAction({ openNewNote: createNote, recordNewNote: recordNote });
  // Quick Notes from a global shortcut or a `rumik://notes/*` link.
  useNoteActionRequests((action) => {
    if (action === "open") openNotes();
    else if (action === "record") toggleRecord();
    else createNote();
  });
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
      // On the Notes screen `C` means New note.
      if (registryRef.current?.request("new-note", { wait: false }) === true) return;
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

  // The sidebar's model: the same builder as the web sidebar, fed with the replica's teams,
  // open-issue counts and open draft, and the place on screen.
  const { changeset } = useOpenChangeset();
  const { settings, setTheme } = useSettings();
  const openIssues = useMemo(
    () =>
      new Map(
        warmTeams.map((team) => [
          team.id,
          countOpen(
            (issues ?? []).filter((row) => row.scopeKey === `team:${team.id}`),
            ctx.statusesById,
          ),
        ]),
      ),
    [warmTeams, issues, ctx],
  );
  const draftTeamId = changeset?.ops[0]?.targetScopeKey.startsWith("team:")
    ? changeset.ops[0].targetScopeKey.slice("team:".length)
    : null;
  const current: NavTarget | null =
    location === null
      ? null
      : location.kind === "home"
        ? { kind: "home" }
        : location.kind === "my-day"
          ? { kind: location.view === "today" ? "today" : "this-week" }
          : location.kind === "notes"
            ? { kind: "notes" }
            : location.kind === "docs"
              ? location.teamId === undefined
                ? { kind: "workspace-docs" }
                : { kind: "team-docs", teamId: location.teamId }
              : location.kind === "team-issues"
                ? { kind: "team-issues", teamId: location.teamId }
                : location.kind === "sprints"
                  ? { kind: "team-sprints", teamId: location.teamId }
                  : location.kind === "settings"
                    ? { kind: "settings" }
                    : location.kind === "workspace"
                      ? { kind: "workspace" }
                      : { kind: "team", teamId: location.teamId };
  const tSidebar = useTranslations("sidebar");
  const nav = buildWorkspaceNav({
    copy: {
      home: tSidebar("home"),
      overview: tSidebar("overview"),
      today: tSidebar("today"),
      thisWeek: tSidebar("thisWeek"),
      workspaceDocs: tSidebar("workspaceDocs"),
      notes: tSidebar("notes"),
      agents: tSidebar("agents"),
      teams: tSidebar("teams"),
      issues: tSidebar("issues"),
      sprints: tSidebar("sprints"),
      docs: tSidebar("docs"),
      privateDrafts: tSidebar("privateDrafts"),
      workspace: tSidebar("workspace"),
      settings: tSidebar("settings"),
      integrations: tSidebar("integrations"),
      usageAndQuotas: tSidebar("usageAndQuotas"),
    },
    teams: warmTeams.map((team) => ({
      id: team.id,
      key: String(team.data.key ?? ""),
      name: String(team.data.name ?? team.id),
    })),
    openIssues,
    draft:
      changeset === null || changeset.ops.length === 0 || draftTeamId === null
        ? null
        : { id: "open", name: changeset.name, count: changeset.ops.length, teamId: draftTeamId },
    current,
    // Home is shared with the web; Settings is this device's and the account's page; the web-only
    // screens (Integrations, Usage) are not here.
    options: {
      home: true,
      notes: true,
      settings: true,
      integrations: false,
      usage: false,
      directory: true,
      sprints: true,
    },
  });

  // Agents and Preferences are web screens: the desktop opens them in the browser.
  const webUrl = activeServer?.webUrl ?? import.meta.env.VITE_WEB_URL;
  const workspaceSlug = typeof workspace?.data.slug === "string" ? workspace.data.slug : null;
  const agentsHref = agentsUrlOf(webUrl, workspaceSlug);
  const resolve: NavResolver = (target) => {
    const at = (place: DesktopLocation) => ({
      onClick: (event?: MouseEvent) => openPlace(place, event),
      onAuxClick: (event: MouseEvent) => openInNewTab(place, event),
    });
    switch (target.kind) {
      case "home":
        return at({ kind: "home" });
      case "today":
        return at(myDay("today"));
      case "this-week":
        return at(myDay("this-week"));
      case "workspace-docs":
        return at(docsPlace());
      case "notes":
        return at({ kind: "notes", noteId: null });
      case "team-docs":
        return at(docsPlace(target.teamId));
      case "team-issues":
        return at(teamLocation(target.teamId));
      case "team-sprints":
        return at({ kind: "sprints", teamId: target.teamId });
      case "settings":
        return at({ kind: "settings" });
      case "workspace":
        return at({ kind: "workspace" });
      case "team":
        return at({ kind: "team", teamId: target.teamId });
      case "agents":
        return { onClick: () => openExternalUrl(agentsHref) };
      default:
        // Integrations and Usage are web screens the desktop does not list.
        return {};
    }
  };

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
            <RumikSidebar>
              <RumikSidebarHeader
                onCompose={openNewIssue}
                switcher={
                  <WorkspaceAccountSwitcher
                    mark={<RumikMark size={18} />}
                    name={
                      typeof workspace?.data.name === "string" ? workspace.data.name : "Workspace"
                    }
                    preferencesUrl={preferencesUrlOf(webUrl, workspaceSlug)}
                    nameLink={{
                      ...resolve({ kind: "workspace" }),
                      selected: location?.kind === "workspace",
                    }}
                  />
                }
              />
              <RumikSidebarSearch onOpen={toggleCommandMenu} />
              <RumikSidebarBody>
                <RumikSidebarNav sections={nav} resolve={resolve} />
              </RumikSidebarBody>
              <RumikSidebarFooter
                trailing={
                  <RumikSidebarThemeToggle
                    theme={settings.theme}
                    onChange={(next) => void setTheme(next)}
                  />
                }
              >
                <DesktopSyncFooter />
              </RumikSidebarFooter>
            </RumikSidebar>
          )
        }
      >
        <CommandMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          commands={[
            { id: "new-issue", label: "Create new issue", keys: ["C"], run: openNewIssue },
            { id: "new-doc", label: "Create new doc", run: createDoc },
            { id: "new-note", label: "Create new note", run: createNote },
            { id: "search-docs", label: "Search documents", run: searchDocs },
          ]}
          shortcuts={desktopShortcuts()}
          useResults={useDesktopMenuResults}
        />
        <DictationIndicator
          onOpenNote={(noteId) =>
            dispatch({ type: "go", location: { kind: "notes", noteId }, id: createTabId() })
          }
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
          {location?.kind === "settings" ? (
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
              <AiProvidersCard />
              <ShortcutsSettingsCard />
              <DictationSettingsCard />
              <MirrorSettingsCard />
              {workspace === null ? null : (
                <DesktopMembersSettings workspaceId={workspace.id} webUrl={webUrl} />
              )}
            </div>
          ) : location?.kind === "home" ? (
            <DesktopHomeScreen
              workspaceName={
                typeof workspace?.data.name === "string" ? workspace.data.name : "Workspace"
              }
              actions={{
                newIssue: openNewIssue,
                newDoc: createDoc,
                search: toggleCommandMenu,
                openTeam: (teamId, issueId) =>
                  dispatch({
                    type: "go",
                    location: teamLocation(teamId, issueId ?? null),
                    id: createTabId(),
                  }),
                openDoc: (docId, teamId) =>
                  dispatch({
                    type: "go",
                    location: {
                      kind: "docs",
                      docId,
                      tab: "editor",
                      ...(teamId === null ? {} : { teamId }),
                    },
                    id: createTabId(),
                  }),
                openMyDay: () => openPlace(myDay("today")),
                openDocs: () => openPlace(docsPlace()),
                openAgents: () => openExternalUrl(agentsHref),
              }}
            />
          ) : shellLoading ? (
            // Settings and Home are checked first on purpose: see "first launch shows skeletons"
            // in docs/features/desktop-tauri.md.
            <ShellLoading />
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
          ) : location?.kind === "notes" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>
                The workspace is not available right now. Notes need it.
              </p>
            ) : (
              <DesktopNotesScreen
                workspaceId={workspace.id}
                noteId={location.noteId}
                onNavigate={(noteId) =>
                  dispatch({
                    type: "go",
                    location: { kind: "notes", noteId },
                    id: createTabId(),
                  })
                }
                teams={warmTeams.map((team) => ({
                  id: team.id,
                  name: String(team.data.name ?? team.data.key ?? "Team"),
                }))}
                onOpenTeam={(teamId) =>
                  dispatch({
                    type: "go",
                    location: { kind: "team-issues", teamId, layout: "list", peekIssueId: null },
                    id: createTabId(),
                  })
                }
              />
            )
          ) : location?.kind === "sprints" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>The workspace is not available right now.</p>
            ) : (
              <DesktopSprintsScreen
                key={`${active?.tab.id}|${location.teamId}`}
                workspaceId={workspace.id}
                teamId={location.teamId}
              />
            )
          ) : location?.kind === "workspace" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>The workspace is not available right now.</p>
            ) : (
              <DesktopWorkspacePage
                workspaceId={workspace.id}
                onOpenTeam={(teamId) => openPlace({ kind: "team", teamId })}
                onOpenMembersSettings={() => openPlace({ kind: "settings" })}
              />
            )
          ) : location?.kind === "team" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>The workspace is not available right now.</p>
            ) : (
              <DesktopTeamPage
                key={`${active?.tab.id}|${location.teamId}`}
                workspaceId={workspace.id}
                teamId={location.teamId}
                onOpenIssues={(teamId) => openPlace(teamLocation(teamId))}
                onOpenDoc={(teamId, docId) =>
                  openPlace({ kind: "docs", docId, tab: "editor", teamId })
                }
                {...(workspaceSlug === null
                  ? {}
                  : {
                      onOpenSettings: (teamKey: string) =>
                        openExternalUrl(teamSettingsUrlOf(webUrl, workspaceSlug, teamKey)),
                    })}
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
              onViewChange={(view, nextLayout) => {
                // All issues is the absence of the key, so one place has one location. A saved
                // calendar view brings the calendar layout along, in the same location.
                const { view: _current, ...rest } = location;
                const moved = nextLayout === undefined ? rest : { ...rest, layout: nextLayout };
                dispatch({
                  type: "replace",
                  location: view === undefined ? moved : { ...moved, view },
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
              webUrl={webUrl}
              workspace={workspace}
              draftState={draft}
              focusSearch={searchFocusTabId === active.tab.id}
              onSearchFocused={() => clearSearchFocus(active.tab.id)}
            />
          ) : warmTeams.length === 0 ? (
            <p style={{ margin: 0, padding: 24 }}>You are not in any team yet.</p>
          ) : (
            <ShellLoading />
          )}
        </div>
      </AppShell>
    </MirrorSyncProvider>
  );
}
