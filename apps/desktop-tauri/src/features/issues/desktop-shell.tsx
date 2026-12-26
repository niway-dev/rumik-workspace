import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { errorCopy } from "@rumik/convex-api/convex/lib/errors";
import { useTranslations } from "@rumik/i18n";
import {
  useOpenChangeset,
  useRejected,
  useReplicaRows,
  useCalendar,
  useInbox,
  useIsSyncOffline,
  useMemberPrefs,
  useReplicaScopes,
  useSyncStatus,
} from "@rumik/sync-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  CommandMenu,
  CommandRegistryProvider,
  NavShell,
  RumikSidebarFooter,
  RumikSidebarThemeToggle,
  Skeleton,
  SyncFooter,
  Toaster,
  buildAreaPanel,
  menuShortcuts,
  PENDING_MS,
  resolveNewIssueTarget,
  useCommandHandler,
  useCommandRegistry,
  type AreaResolver,
  type MenuShortcut,
  type NewMenuCopy,
  type PanelResolver,
  type PanelTarget,
} from "@rumik/web-ui";
import { openExternalUrl } from "@/lib/open-external-url";
import { AccountMenu } from "@/features/account/account-menu";
import { DesktopWorkspaceSwitcher } from "./desktop-workspace-switcher";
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
import {
  ChromeBrandMark,
  ChromeSeparator,
  ChromeTabBarSlot,
  useWindowChrome,
} from "@/features/tabs/window-chrome";
import { DesktopDocsScreen } from "@/features/docs/docs-screen";
import { useCreatePrivateDoc } from "@/features/docs/use-create-private-doc";
import { useNoteActionRequests, type OpenNoteRequest } from "@/features/notes/note-action-bus";
import { useOpenNoteRequests } from "@/features/notes/use-open-note-requests";
import { useReplicaKey } from "@/features/sync/desktop-sync-provider";
import { RecorderPanelBridge } from "@/features/recorder-panel/recorder-panel-bridge";
import { DesktopDictationProvider } from "@/features/notes/dictation/desktop-dictation-provider";
import { RecordingAnnouncer } from "@/features/notes/dictation/recording-announcer";
import { DictationIndicator } from "@/features/notes/dictation/dictation-indicator";
import { useRecordAction } from "@/features/notes/dictation/use-record-action";
import { DesktopNotesScreen } from "@/features/notes/notes-screen";
import { DesktopHomeScreen } from "@/features/home/desktop-home-screen";
import { DesktopInboxScreen } from "@/features/inbox/desktop-inbox-screen";
import { DesktopCalendarScreen } from "@/features/calendar/desktop-calendar-screen";
import { DesktopTrashScreen } from "@/features/trash/desktop-trash-screen";
import { HomePanelSource, NO_HOME_PANEL } from "@/features/nav/home-panel-source";
import {
  DesktopUnpublishedStrip,
  UnpublishedDocsCountSource,
} from "@/features/nav/unpublished-reminder";
import { DesktopSprintsScreen } from "@/features/sprints/desktop-sprints-screen";
import {
  DESKTOP_RAIL_AREAS,
  areaOfLocation,
  areaPlace,
  panelTargetOfLocation,
  placeOfPanelTarget,
} from "@/features/nav/desktop-nav";
import { DesktopPrivateDraftEntry } from "@/features/nav/private-draft-entry";
import { useDesktopAreaChords } from "@/features/nav/use-area-chords";
import { IssuesEmptyState } from "./issues-empty-state";
import { MyDayScreen } from "./my-day-screen";
import { useDesktopMenuResults } from "./menu-results";
import { TeamIssuesScreen, type DraftState } from "./team-issues-screen";
import { warmTeamsOf } from "./replica-view";
import { useOpenIssueCounts } from "./use-open-issue-counts";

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

/** Every shortcut the desktop handles, for the command menu's list (the registry's table). */
function desktopShortcuts(): MenuShortcut[] {
  return menuShortcuts("desktop", isMac() ? "mac" : "other");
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

/** The plus of the menu's create actions (the desktop app carries no icon library). */
const PLUS_GLYPH = (
  <svg
    width={15}
    height={15}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
  >
    <path d="M8 3v10M3 8h10" />
  </svg>
);

const TRASH_GLYPH = (
  <svg
    width={15}
    height={15}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
  >
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8" />
  </svg>
);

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
  const chrome = useWindowChrome();
  const profileKey = useReplicaKey();
  const servers = useServers();
  const activeServer = servers?.profiles.find((profile) => profile.id === servers.activeServerId);
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const openIssueCounts = useOpenIssueCounts();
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
  const privateDoc = useCreatePrivateDoc(workspace?.id ?? "");

  const warmTeams = useMemo(() => warmTeamsOf(teams, scopes?.warm), [teams, scopes]);

  // First launch: the replica has no access state yet, or is still downloading the workspace (its
  // teams). That is loading, never "no teams": the canvas shows skeletons, not a blank screen or
  // the empty message.
  const shellLoading = scopes === undefined || teams === undefined || !scopes.ready.includes("ws");

  const location = active?.location ?? null;
  // A team the server takes away keeps its tab, which says so, instead of the app jumping to
  // another team under the member's hands.
  const currentId = location?.kind === "team-issues" ? location.teamId : null;
  // The team the member is working in, on any team screen (issues, overview, sprints, team docs):
  // New -> Issue starts from it, so the menu never asks for a team the screen already names.
  const contextTeamId =
    location?.kind === "team-issues" || location?.kind === "team" || location?.kind === "sprints"
      ? location.teamId
      : location?.kind === "docs"
        ? (location.teamId ?? null)
        : null;

  // The layout is the member's, not the team's: it carries over to the next team.
  const teamLocation = (id: string, peekIssueId: string | null = null): DesktopLocation => ({
    kind: "team-issues",
    teamId: id,
    layout: location?.kind === "team-issues" ? location.layout : "list",
    peekIssueId,
  });
  // A restored no-team Issues tab is no longer empty once the member has a team (for example
  // after joining or accepting an invitation): move it to the first team's issues.
  const firstWarmTeamId = warmTeams[0]?.id ?? null;
  useEffect(() => {
    if (shellLoading || location?.kind !== "issues-empty" || firstWarmTeamId === null) return;
    dispatch({
      type: "replace",
      location: { kind: "team-issues", teamId: firstWarmTeamId, layout: "list", peekIssueId: null },
    });
  }, [shellLoading, location?.kind, firstWarmTeamId, dispatch]);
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

  // The team the new issue goes to when none is chosen: the one on screen, else the first warm
  // team. The issues screen registers its handler on mount and runs the pending request.
  const newIssueTeamId = contextTeamId ?? warmTeams[0]?.id ?? null;
  // A team chosen in the New menu that is not on screen: the tab moves there first, and the
  // request waits until that team's screen is the one mounted, so the old team's handler never
  // answers for it.
  const [issueTeamWanted, setIssueTeamWanted] = useState<string | null>(null);
  const openNewIssue = useCallback(
    (teamId?: string) => {
      const target = teamId ?? newIssueTeamId;
      if (target === null) return;
      if (target === currentId) {
        // On that team's issues (maybe still loading): the request runs when its handler mounts.
        registry?.request("new-issue", { wait: true });
        return;
      }
      setIssueTeamWanted(target);
      dispatch({
        type: "go",
        location: { kind: "team-issues", teamId: target, layout: "list", peekIssueId: null },
        id: createTabId(),
      });
    },
    [registry, newIssueTeamId, currentId, dispatch],
  );
  useEffect(() => {
    if (issueTeamWanted === null || currentId !== issueTeamWanted) return;
    setIssueTeamWanted(null);
    registry?.request("new-issue", { wait: true });
  }, [issueTeamWanted, currentId, registry]);
  // A guarded move the member declines (Stay on an unsaved editor) never reaches the team, so the
  // wish expires with the registry's own pending window instead of opening a composer much later.
  useEffect(() => {
    if (issueTeamWanted === null) return;
    const timer = setTimeout(() => setIssueTeamWanted(null), PENDING_MS);
    return () => clearTimeout(timer);
  }, [issueTeamWanted]);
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
  // An open-note request that arrived before the tabs finished loading waits for them.
  const [pendingOpenNote, setPendingOpenNote] = useState<OpenNoteRequest | null>(null);
  useEffect(() => {
    if (tabsState === null || pendingOpenNote === null) return;
    setPendingOpenNote(null);
    if (profileKey === null || pendingOpenNote.profileKey !== profileKey) return;
    if (Date.now() >= pendingOpenNote.expiresAtMs) return;
    dispatch({
      type: "go",
      location: { kind: "notes", noteId: pendingOpenNote.noteId },
      id: createTabId(),
    });
  }, [tabsState, pendingOpenNote, profileKey, dispatch]);
  // Dictation is opt-in: while it is off (the default) `record` opens a new note, as before, and
  // says so; the microphone is never touched without the setting and a press.
  const toggleRecord = useRecordAction({ openNewNote: createNote, recordNewNote: recordNote });
  useOpenNoteRequests(profileKey);
  // Quick Notes from a global shortcut or a `rumik://notes/*` link, and an open-note request
  // from the tray: `go` focuses the tab already showing that note, else moves this tab to it.
  // An open note request must belong to the active profile and be within its original expiry.
  useNoteActionRequests((request) => {
    if (typeof request !== "string") {
      if (profileKey === null || request.profileKey !== profileKey) return;
      if (Date.now() >= request.expiresAtMs) return;
      if (tabsState === null) {
        setPendingOpenNote(request);
        return;
      }
      dispatch({
        type: "go",
        location: { kind: "notes", noteId: request.noteId },
        id: createTabId(),
      });
      return;
    }
    if (request === "open") openNotes();
    else if (request === "record") toggleRecord();
    else createNote();
  });
  const toggleCommandMenu = useCallback(() => setMenuOpen((open) => !open), []);
  // A screen's own "Search docs" button opens the same menu.
  useCommandHandler("open-command-menu", () => setMenuOpen(true));
  const syncOffline = useIsSyncOffline();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const openNewMenu = useCallback(() => setNewMenuOpen(true), []);
  // `C` creates an issue in the team on screen or the member's only warm team; with several
  // teams and none on screen (or no team) the rail's New menu is the team picker.
  const createIssue = useCallback(() => {
    const target = resolveNewIssueTarget(
      warmTeams.map((team) => ({
        id: team.id,
        label: String(team.data.name ?? team.data.key ?? team.id),
      })),
      contextTeamId,
    );
    if (target.kind === "team") {
      openNewIssue(target.teamId);
      return;
    }
    setNewMenuOpen(true);
  }, [contextTeamId, openNewIssue, warmTeams]);
  useDesktopShortcuts({ openNewMenu, newNote: createNote, toggleCommandMenu });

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
    () => new Map(warmTeams.map((team) => [team.id, openIssueCounts.get(team.id) ?? 0])),
    [warmTeams, openIssueCounts],
  );
  const draftTeamId = changeset?.ops[0]?.targetScopeKey.startsWith("team:")
    ? changeset.ops[0].targetScopeKey.slice("team:".length)
    : null;
  const area = areaOfLocation(location);
  // The panel's Home filters (with their counts), the Inbox badge and the member's pins.
  const [homePanel, setHomePanel] = useState(NO_HOME_PANEL);
  const [unpublishedDocCount, setUnpublishedDocCount] = useState(0);
  const inbox = useInbox();
  const prefs = useMemberPrefs();
  const calendar = useCalendar({ enabled: area === "calendar" });
  // The Calendar is one place per window, so its selected sprint is the shell's own state: the
  // panel's sprint rows and the lanes both set it.
  const [calendarSprintId, setCalendarSprintId] = useState<string | null>(null);
  const navContext = {
    location,
    teamIds: warmTeams.map((team) => team.id),
    pins: homePanel.pins,
  };
  const current: PanelTarget | null = panelTargetOfLocation(location, calendarSprintId);
  const tSidebar = useTranslations("sidebar");
  const tNew = useTranslations("newMenu");
  const newMenuCopy: NewMenuCopy = {
    items: {
      issue: { label: tNew("issue"), note: tNew("issueNote") },
      doc: { label: tNew("doc"), note: tNew("docNote") },
      note: { label: tNew("note"), note: tNew("noteNote") },
      record: { label: tNew("record"), note: tNew("recordNote") },
    },
    chooseTeam: tNew("chooseTeam"),
    noTeam: tNew("noTeam"),
  };
  const model = buildAreaPanel({
    area,
    app: "desktop",
    teams: warmTeams.map((team) => ({
      id: team.id,
      key: String(team.data.key ?? ""),
      name: String(team.data.name ?? team.id),
    })),
    current,
    openIssues,
    homeCounts: homePanel.counts,
    pins: homePanel.pins.map((pin) => ({ id: pin.id, label: pin.label })),
    // Until the replica answers, the Calendar's panel lists the teams alone.
    ...(calendar.state === "ready"
      ? {
          calendar: calendar.lanes.map((lane) => ({
            teamId: lane.teamId,
            sprints: lane.sprints.map((sprint) => ({ id: sprint.id, label: sprint.label })),
          })),
        }
      : {}),
    copy: {
      myWork: tSidebar("myWork"),
      assignedToMe: tSidebar("assignedToMe"),
      createdByMe: tSidebar("createdByMe"),
      pins: tSidebar("pins"),
      areas: {
        home: tSidebar("home"),
        inbox: tSidebar("inbox"),
        issues: tSidebar("issues"),
        docs: tSidebar("docs"),
        notes: tSidebar("notes"),
        calendar: tSidebar("calendar"),
        settings: tSidebar("settings"),
      },
      today: tSidebar("today"),
      thisWeek: tSidebar("thisWeek"),
      workspace: tSidebar("workspace"),
      agents: tSidebar("agents"),
      teams: tSidebar("teams"),
      inbox: tSidebar("inbox"),
      issues: tSidebar("issues"),
      sprints: tSidebar("sprints"),
      overview: tSidebar("overview"),
      trash: tSidebar("trash"),
    },
  });

  // Agents and Preferences are web screens: the desktop opens them in the browser.
  const webUrl = activeServer?.webUrl ?? import.meta.env.VITE_WEB_URL;
  const workspaceSlug = typeof workspace?.data.slug === "string" ? workspace.data.slug : null;
  const agentsHref = agentsUrlOf(webUrl, workspaceSlug);
  const at = (place: DesktopLocation) => ({
    onClick: (event?: MouseEvent) => openPlace(place, event),
    onAuxClick: (event: MouseEvent) => openInNewTab(place, event),
  });
  // A rail click is the sidebar's old `go`: focus the tab already there, else move this tab (a
  // pinned tab stays put and the place opens in another); a mod-click is one more tab.
  const resolveArea: AreaResolver = (id) => {
    const place = areaPlace(id, navContext);
    return place === null ? {} : at(place);
  };
  const resolvePanel: PanelResolver = (target) => {
    if (target.kind === "agents") return { onClick: () => openExternalUrl(agentsHref) };
    if (target.kind === "calendar-sprint") {
      const toCalendar = at({ kind: "calendar" });
      return {
        onClick: (event) => {
          setCalendarSprintId(target.sprintId);
          toCalendar.onClick(event);
        },
        onAuxClick: (event) => {
          setCalendarSprintId(target.sprintId);
          toCalendar.onAuxClick(event);
        },
      };
    }
    const place = placeOfPanelTarget(target, navContext);
    return place === null ? {} : at(place);
  };
  const goToArea = (id: Parameters<typeof areaPlace>[0]) => {
    const place = areaPlace(id, navContext);
    if (place !== null) dispatch({ type: "go", location: place, id: createTabId() });
  };
  useDesktopAreaChords({
    "create-issue": createIssue,
    "go-home": () => goToArea("home"),
    "go-inbox": () => goToArea("inbox"),
    "go-issues": () => goToArea("issues"),
    "go-docs": () => goToArea("docs"),
    "go-calendar": () => goToArea("calendar"),
    "go-notes": () => goToArea("notes"),
    "go-settings": () => goToArea("settings"),
  });
  // The docs explorer and the notes list are drawn in the panel by their screens (a portal into
  // these slots), so each screen keeps owning its state.
  const [docsHost, setDocsHost] = useState<HTMLElement | null>(null);
  const [notesHost, setNotesHost] = useState<HTMLElement | null>(null);
  const slotStyle = {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    minHeight: 0,
  } as const;
  const draftEntry = {
    name: changeset?.name ?? "",
    count: changeset?.ops.length ?? 0,
    teamId: draftTeamId ?? "",
  };

  const activeDocId =
    location?.kind === "docs" && location.tab === "editor" ? location.docId : null;

  return (
    <MirrorSyncProvider>
      <HomePanelSource onChange={setHomePanel} />
      <UnpublishedDocsCountSource onChange={setUnpublishedDocCount} />
      <ChromeTabBarSlot present={tabsState !== null}>
        {tabsState === null ? null : <ChromeBrandMark />}
        <DesktopWorkspaceSwitcher
          onSettings={() => {
            if (tabsState !== null) openPlace({ kind: "settings" });
            else if (chrome?.settingsOpen === false) chrome.toggleSettings();
          }}
        />
        {tabsState === null ? null : <ChromeSeparator />}
        <DesktopTabBar />
      </ChromeTabBarSlot>
      <NavShell
        fill
        footer={
          <DesktopUnpublishedStrip
            workspaceId={workspace?.id ?? ""}
            locationKey={JSON.stringify(location)}
            onHome={location?.kind === "home"}
            activeDocId={activeDocId}
            onOpenDoc={(docId) =>
              dispatch({
                type: "go",
                location: { kind: "docs", docId, tab: "editor" },
                id: createTabId(),
              })
            }
          />
        }
        rail={{
          app: "desktop",
          area,
          areas: DESKTOP_RAIL_AREAS,
          badges: { inbox: inbox.unreadCount, docs: unpublishedDocCount },
          badgeLabel: (areaId, count) =>
            areaId === "docs"
              ? tSidebar("unpublishedDocsCount", { count })
              : tSidebar("unreadCount", { count }),
          resolve: resolveArea,
          areaLabels: {
            home: tSidebar("home"),
            inbox: tSidebar("inbox"),
            issues: tSidebar("issues"),
            docs: tSidebar("docs"),
            notes: tSidebar("notes"),
            calendar: tSidebar("calendar"),
            settings: tSidebar("settings"),
          },
          newLabel: tNew("label"),
          account: <AccountMenu preferencesUrl={preferencesUrlOf(webUrl, workspaceSlug)} />,
          newMenu: {
            open: newMenuOpen,
            onOpenChange: setNewMenuOpen,
            copy: newMenuCopy,
            teams: warmTeams.map((team) => ({
              id: team.id,
              label: String(team.data.name ?? team.data.key ?? team.id),
            })),
            contextTeamId,
            onIssue: (teamId) => openNewIssue(teamId),
            onDoc: createDoc,
            onNote: createNote,
            onRecord: toggleRecord,
          },
          onSearch: toggleCommandMenu,
        }}
        panel={{
          model,
          resolve: resolvePanel,
          onUnpinPin: (pinId) => prefs.removePin(pinId),
          // The docs screen draws the explorer's header: without it the panel titles itself.
          slotPending: location?.kind === "docs" && (shellLoading || workspace === null),
          footer: (
            <>
              <DesktopPrivateDraftEntry
                draft={
                  changeset === null || changeset.ops.length === 0 || draftTeamId === null
                    ? null
                    : draftEntry
                }
                label={tSidebar("privateDrafts")}
                onOpen={(teamId, event) => openPlace(teamLocation(teamId), event)}
                onAuxOpen={(teamId, event) => openInNewTab(teamLocation(teamId), event)}
              />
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
            </>
          ),
          slots: {
            "docs-explorer": <div ref={setDocsHost} style={slotStyle} />,
            "notes-list": <div ref={setNotesHost} style={slotStyle} />,
          },
        }}
      >
        {/* The toasts of delete and archive, with their Undo. */}
        <Toaster />
        <CommandMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          {...(workspace === null ? {} : { onCreatePrivateDoc: privateDoc.create })}
          online={!syncOffline}
          commands={[
            { id: "new-doc", label: "Create new doc", icon: PLUS_GLYPH, run: createDoc },
            {
              id: "new-issue",
              label: "Create new issue",
              icon: PLUS_GLYPH,
              keys: ["C"],
              run: () => openNewIssue(),
            },
            { id: "new-note", label: "Create new note", icon: PLUS_GLYPH, run: createNote },
            {
              id: "open-trash",
              label: "Open Trash",
              icon: TRASH_GLYPH,
              run: () => openPlace({ kind: "trash" }),
            },
          ]}
          shortcuts={desktopShortcuts()}
          useResults={useDesktopMenuResults}
        />
        <AlertDialog
          open={privateDoc.failure !== null}
          onOpenChange={(open) => (open ? undefined : privateDoc.dismiss())}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>The doc was not created</AlertDialogTitle>
              <AlertDialogDescription role="alert">{privateDoc.failure}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Close</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <RecorderPanelBridge />
        <RecordingAnnouncer />
        <DictationIndicator
          pillShown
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
                <DesktopMembersSettings
                  workspaceId={workspace.id}
                  siteUrl={activeServer?.convexSiteUrl ?? import.meta.env.VITE_CONVEX_SITE_URL}
                />
              )}
            </div>
          ) : location?.kind === "home" ? (
            <DesktopHomeScreen
              {...(location.filter === undefined ? {} : { filter: location.filter })}
              workspaceName={
                typeof workspace?.data.name === "string" ? workspace.data.name : "Workspace"
              }
              actions={{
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
                openInbox: () => openPlace({ kind: "inbox" }),
                openSprints: (teamId) =>
                  dispatch({
                    type: "go",
                    location: { kind: "sprints", teamId },
                    id: createTabId(),
                  }),
                openNote: (noteId) =>
                  dispatch({
                    type: "go",
                    location: { kind: "notes", noteId },
                    id: createTabId(),
                  }),
                newNote: createNote,
              }}
            />
          ) : location?.kind === "inbox" ? (
            <DesktopInboxScreen
              onOpenIssue={(item) => {
                if (item.teamId === undefined) return;
                dispatch({
                  type: "go",
                  location: {
                    kind: "team-issues",
                    teamId: item.teamId,
                    layout: "list",
                    peekIssueId: item.issueId,
                  },
                  id: createTabId(),
                });
              }}
            />
          ) : location?.kind === "calendar" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>The workspace is not available right now.</p>
            ) : (
              <DesktopCalendarScreen
                key={active?.tab.id}
                workspaceId={workspace.id}
                selectedSprintId={calendarSprintId}
                onSelect={setCalendarSprintId}
              />
            )
          ) : location?.kind === "trash" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>The workspace is not available right now.</p>
            ) : (
              <DesktopTrashScreen key={active?.tab.id} workspaceId={workspace.id} />
            )
          ) : shellLoading ? (
            // Settings and Home are checked first on purpose: see "first launch shows skeletons"
            // in docs/features/desktop-tauri.md.
            <ShellLoading />
          ) : location?.kind === "issues-empty" ? (
            warmTeams.length === 0 ? (
              <IssuesEmptyState
                workspaceSlug={workspaceSlug}
                webUrl={webUrl}
                onOpenWorkspace={() => openPlace({ kind: "workspace" })}
              />
            ) : (
              <ShellLoading />
            )
          ) : location?.kind === "docs" ? (
            workspace === null ? (
              <p style={{ margin: 0, padding: 24 }}>
                The workspace is not available right now. Docs need it.
              </p>
            ) : (
              <DesktopDocsScreen
                key={active?.tab.id}
                onOpenTrash={() => openPlace({ kind: "trash" })}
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
                panelHost={docsHost}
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
                panelHost={notesHost}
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
                onOpenSettings={() => openPlace({ kind: "settings" })}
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
              onOpenSprint={() =>
                dispatch({
                  type: "go",
                  location: { kind: "sprints", teamId: location.teamId },
                  id: createTabId(),
                })
              }
              onOpenTrash={() => openPlace({ kind: "trash" })}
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
      </NavShell>
    </MirrorSyncProvider>
  );
}
