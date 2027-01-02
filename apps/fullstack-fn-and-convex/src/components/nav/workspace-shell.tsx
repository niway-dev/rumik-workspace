import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { resolveDisplayMode } from "@rumik/domain/deployment";
import {
  CommandRegistryProvider,
  NavShell,
  RumikMark,
  SidebarItem,
  WorkspaceSwitcher,
  areaOfWebPath,
  buildAreaPanel,
  currentOs,
  matchesShortcut,
  useCommandRegistry,
  resolveNewIssueTarget,
  type AreaId,
  type AreaResolver,
  type PanelResolver,
  type PanelTarget,
  type SwitcherDeploymentGroup,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { env } from "@/env/client";
import {
  countOfflineDrafts,
  useCalendar,
  useInbox,
  useMemberPrefs,
  useNoteActions,
  useReplicaRows,
  useSyncEngine,
  useSyncStatus,
  useRunningSprint,
} from "@rumik/sync-react";

import {
  WorkspaceCommandMenu,
  useCreateDoc,
  useOpenNewIssue,
} from "@/components/command-menu/workspace-commands";
import { DocsPanel } from "@/components/docs/docs-panel";
import { HomeShellContext } from "@/components/home/home-shell-context";
import { AccountMenu } from "@/components/nav/account-menu";
import { NotesPanelHostContext } from "@/components/notes/notes-panel-host";
import { useWebNoteServer } from "@/components/notes/use-web-note-server";
import { PrivateDraftEntry } from "@/components/nav/private-draft-entry";
import { useSectionAnchor } from "@/components/settings/use-section-anchor";
import { WebSettingsPanel } from "@/components/settings/web-settings-panel";
import { useAreaChords } from "@/components/nav/use-area-chords";
import { SIGN_OUT_FAILED, unsyncedWarning } from "@/components/sync/account-footer";
import { holdsUncountedWork, UNSYNCED_COPY_WARNING } from "@/lib/sync/sign-out-warning";
import { HomePanelSource, NO_HOME_PANEL } from "@/components/nav/home-panel-source";
import {
  UnpublishedDocsCountSource,
  WebUnpublishedStrip,
} from "@/components/nav/unpublished-reminder";
import { KeepReplicaWarm } from "@/components/sync/keep-replica-warm";
import { SessionEndedNotice } from "@/components/sync/session-ended-notice";
import { SyncFooter } from "@/components/sync/sync-footer";
import { useSignOut } from "@/hooks/use-session";
import { docsLocationOf } from "@/lib/docs/docs-nav";
import { areaDestination, panelTargetOfPath, pinDestination } from "@/lib/nav/web-nav";
import { errorMessage } from "@/lib/convex-errors";
import { useOpenIssueCounts } from "@/lib/nav/use-open-issue-counts";

/** The areas the web rail shows. */
const WEB_RAIL_AREAS: readonly AreaId[] = ["home", "inbox", "issues", "docs", "notes", "calendar"];
type Props = {
  slug: string;
  workspaceId: string;
  workspaceName: string;
  isAdmin: boolean;
  children: ReactNode;
};

const isPlainClick = (event: MouseEvent<HTMLElement>) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The router marks a link `aria-current` on its own, by route. Two panel rows can share a route
 * (Issues and Views, Workspace and Teams), so the router's match is exact here and the panel's own
 * `selected` decides the row.
 */
const PANEL_ACTIVE = { exact: true, includeSearch: true, includeHash: true } as const;

/**
 * The web app's navigation shell: the rail says where you are, the panel says what is inside, the
 * route fills the rest. Both read the URL, so a deep link, a reload and Back/Forward land in the
 * right area with their search values untouched. Teams live inside the Issues panel; the docs
 * explorer is the Docs panel.
 */
export function WorkspaceShell(props: Props) {
  // The provider sits above the body: the rail's New button reads the registry (`useOpenNewIssue`).
  return (
    <CommandRegistryProvider>
      <KeepReplicaWarm />
      <ShellBody {...props} />
    </CommandRegistryProvider>
  );
}

function ShellBody({ slug, workspaceId, workspaceName, isAdmin, children }: Props) {
  const registry = useCommandRegistry();
  const router = useRouter();
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const search = useSearch({ strict: false }) as {
    view?: string;
    filter?: string;
    sprint?: string;
    doc?: string;
    tab?: string;
  };
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const createDoc = useCreateDoc(slug);
  const noteServer = useWebNoteServer(workspaceId);
  const noteActions = useNoteActions(workspaceId, noteServer);
  const createNote = useCallback(async () => {
    try {
      const created = await noteActions.createNote();
      await navigate({
        to: "/w/$slug/notes",
        params: { slug },
        search: { note: created.noteId },
      });
    } catch (error) {
      window.alert(errorMessage(error));
    }
  }, [noteActions, navigate, slug]);
  const [notesHost, setNotesHost] = useState<HTMLElement | null>(null);
  const { store, signOutLocal } = useSyncEngine();
  const { pending } = useSyncStatus();
  const signOut = useSignOut(signOutLocal);
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const replicaTeams = useReplicaRows("teams");

  const base = `/w/${slug}`;
  // Live `listTeams` lists the member's teams; until it answers, the replica's teams stand in so
  // the panel paints before Convex does.
  const memberTeams = useMemo(
    () =>
      teams !== undefined
        ? teams
            .filter((team) => team.isMember)
            .map((team) => ({ id: team.teamId, key: team.key, name: team.name }))
        : (replicaTeams ?? [])
            .filter((row) => row.data.archivedAt === undefined && typeof row.data.key === "string")
            .map((row) => ({
              id: row.id,
              key: String(row.data.key),
              name: String(row.data.name ?? row.data.key),
            })),
    [teams, replicaTeams],
  );
  const openIssues = useOpenIssueCounts();
  // The Settings sidebar lists, for an owner or admin, every team and not only the ones they are in.
  const settingsTeams = useMemo(
    () =>
      teams !== undefined
        ? teams
            .filter((team) => isAdmin || team.isMember)
            .map((team) => ({
              id: team.teamId,
              key: team.key,
              name: team.name,
              isMember: team.isMember,
              canManage: isAdmin || team.myRole === "lead",
            }))
        : memberTeams.map((team) => ({ ...team, isMember: true, canManage: isAdmin })),
    [teams, memberTeams, isAdmin],
  );
  useSectionAnchor();

  const area: AreaId = areaOfWebPath(pathname) ?? "home";
  const current = panelTargetOfPath(pathname, base, memberTeams, { ...search, hash });
  const docsLocation = docsLocationOf(pathname, slug);
  const teamKeyOnScreen = memberTeams.find(
    (team) => current !== null && "teamId" in current && current.teamId === team.id,
  )?.key;
  const teamIdOnScreen = memberTeams.find((team) => team.key === teamKeyOnScreen)?.id;
  const menuTarget = resolveNewIssueTarget(
    memberTeams.map((team) => ({ id: team.id, label: team.name })),
    teamIdOnScreen ?? null,
  );
  const menuHasRunningSprint = useRunningSprint(
    menuTarget.kind === "team" ? menuTarget.teamId : "",
  );
  const newIssueNote =
    menuTarget.kind === "team" && menuHasRunningSprint ? "Yours, in this sprint" : "Yours";
  const destinationContext = {
    slug,
    teamKey: teamKeyOnScreen,
    firstTeamKey: memberTeams[0]?.key,
  };

  const [menuOpen, setMenuOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const isHomePage = pathname === base || pathname === `${base}/`;
  const [homeResetToken, setHomeResetToken] = useState(0);
  const [homeNewIssueRequest, setHomeNewIssueRequest] = useState<{
    teamId: string;
    seq: number;
  } | null>(null);
  const resetHome = () => {
    if (isHomePage) setHomeResetToken((token) => token + 1);
  };
  // `⌘\` hides the panel while Docs is on screen; leaving Docs shows it again.
  const [docsPanelHidden, setDocsPanelHidden] = useState(false);
  useEffect(() => {
    if (area !== "docs") return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !matchesShortcut(
          "docsSidebarToggle",
          {
            key: event.key,
            code: event.code,
            shiftKey: false,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: false,
          },
          { app: "web", os: currentOs(), anyMod: true },
        )
      ) {
        return;
      }
      event.preventDefault();
      setDocsPanelHidden((hidden) => !hidden);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [area]);
  useEffect(() => {
    if (area !== "docs") setDocsPanelHidden(false);
  }, [area]);

  const goToArea = (id: AreaId) => {
    const destination = areaDestination(id, destinationContext);
    if (destination === null) return;
    void navigate(destination as never);
  };
  useAreaChords({
    "go-home": () => {
      resetHome();
      goToArea("home");
    },
    "go-inbox": () => goToArea("inbox"),
    "go-issues": () => goToArea("issues"),
    "go-docs": () => goToArea("docs"),
    "go-notes": () => goToArea("notes"),
    "go-calendar": () => goToArea("calendar"),
    "go-settings": () => goToArea("settings"),
  });

  const resolveArea: AreaResolver = (id) => {
    const destination = areaDestination(id, destinationContext);
    if (destination === null) return {};
    const href = router.buildLocation(destination as never).href;
    return {
      href,
      onClick: (event) => {
        // A modified click keeps the browser's own "open in a new tab".
        if (!isPlainClick(event)) return;
        event.preventDefault();
        if (id === "home") resetHome();
        void navigate(destination as never);
      },
    };
  };

  const [homePanel, setHomePanel] = useState(NO_HOME_PANEL);
  const [unpublishedDocCount, setUnpublishedDocCount] = useState(0);
  const inbox = useInbox();
  const prefs = useMemberPrefs();
  const calendar = useCalendar({ enabled: area === "calendar" });
  const built = buildAreaPanel({
    area,
    app: "web",
    // The Settings area draws the settings sidebar instead of rows.
    settingsSlot: true,
    teams: memberTeams,
    current,
    openIssues,
    isAdmin,
    homeFilters: true,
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
  });

  // On the web Agents is a settings page, so the Issues panel lists teams alone.
  const model =
    built.area === "issues"
      ? { ...built, sections: built.sections.filter((section) => section.id !== "workspace") }
      : built;

  const teamKeyOf = (teamId: string) => memberTeams.find((team) => team.id === teamId)?.key ?? "";
  // `C` creates an issue in the team on screen or the member's only team; with several teams and
  // none on screen (or no team at all) the rail's New menu is the team picker.
  const createIssue = useCallback(() => {
    // See docs/features/home.md#how-it-works
    if (isHomePage) {
      registry?.request("new-issue", { wait: false });
      return;
    }
    const target = resolveNewIssueTarget(
      memberTeams.map((team) => ({ id: team.id, label: team.name })),
      teamIdOnScreen ?? null,
    );
    if (target.kind === "team") {
      const team = memberTeams.find((entry) => entry.id === target.teamId);
      if (team !== undefined) openNewIssue(team.key);
      return;
    }
    setNewMenuOpen(true);
  }, [isHomePage, registry, memberTeams, teamIdOnScreen, openNewIssue]);
  // A pin may name a team the member only reads (an owner or admin who is not a member), so it
  // resolves against every team row the replica holds, not only the member's teams.
  const pinTeamKeyOf = (teamId: string): string | undefined => {
    const key = memberTeams.find((team) => team.id === teamId)?.key;
    if (key !== undefined) return key;
    const row = (replicaTeams ?? []).find(
      (entry) => entry.id === teamId && entry.data.archivedAt === undefined,
    );
    return typeof row?.data.key === "string" ? row.data.key : undefined;
  };
  const resolvePanel: PanelResolver = (target: PanelTarget) => {
    switch (target.kind) {
      case "home":
        return { render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug" params={{ slug }} /> };
      case "today":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/today" params={{ slug }} />,
        };
      case "this-week":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/this-week" params={{ slug }} />,
        };
      case "inbox":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/inbox" params={{ slug }} />,
        };
      case "trash":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/trash" params={{ slug }} />,
        };
      case "workspace-docs":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/docs"
              params={{ slug }}
              search={{ doc: undefined, tab: "editor" }}
            />
          ),
        };
      case "workspace":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/workspace" params={{ slug }} />,
        };
      case "teams":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/workspace"
              params={{ slug }}
              hash="teams"
            />
          ),
        };
      case "team":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/team/$teamKey/settings"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
            />
          ),
        };
      case "team-issues":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/team/$teamKey/issues"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
              search={{ layout: "board", peek: undefined }}
            />
          ),
        };
      case "team-views":
        // Views are a switcher inside the team's issues; this row opens the one every member has.
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/team/$teamKey/issues"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
              search={{ layout: "board", peek: undefined, view: "my-active-work" }}
            />
          ),
        };
      case "team-sprints":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/team/$teamKey/sprints"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
            />
          ),
        };
      case "team-docs":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/team/$teamKey/docs"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
              search={{ doc: undefined, tab: "editor" }}
            />
          ),
        };
      case "agents":
        return {
          render: (
            <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/settings/agents" params={{ slug }} />
          ),
        };
      case "general":
        return {
          render: (
            <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/settings/general" params={{ slug }} />
          ),
        };
      case "settings":
        return {
          render: <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/preferences" params={{ slug }} />,
        };
      case "members":
        return {
          render: (
            <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/settings/members" params={{ slug }} />
          ),
        };
      case "integrations":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/settings/integrations"
              params={{ slug }}
            />
          ),
        };
      case "usage":
        return {
          render: (
            <Link activeOptions={PANEL_ACTIVE} to="/w/$slug/settings/usage" params={{ slug }} />
          ),
        };
      case "security-log":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/settings/security-log"
              params={{ slug }}
            />
          ),
        };
      case "filter":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug"
              params={{ slug }}
              search={{ filter: target.filter }}
            />
          ),
        };
      case "calendar-sprint":
        return {
          render: (
            <Link
              activeOptions={PANEL_ACTIVE}
              to="/w/$slug/calendar"
              params={{ slug }}
              search={{ sprint: target.sprintId }}
            />
          ),
        };
      case "pin": {
        const pin = homePanel.pins.find((entry) => entry.id === target.pinId);
        const destination =
          pin === undefined
            ? null
            : pinDestination(pin, {
                slug,
                teamKeyOf: pinTeamKeyOf,
                firstTeamKey: memberTeams[0]?.key,
              });
        return destination === null
          ? {}
          : {
              render: (
                <Link
                  activeOptions={PANEL_ACTIVE}
                  {...({ ...destination } as { to: "/w/$slug"; params: { slug: string } })}
                />
              ),
            };
      }
      // Notes draws its own list into the panel slot.
      case "notes":
        return {};
    }
  };

  const openPin = (pinId: string) => {
    const pin = homePanel.pins.find((entry) => entry.id === pinId);
    if (pin === undefined) return;
    const destination = pinDestination(pin, {
      slug,
      teamKeyOf: pinTeamKeyOf,
      firstTeamKey: memberTeams[0]?.key,
    });
    if (destination === null) return;
    if (destination.to === "/w/$slug") resetHome();
    void navigate(destination as never);
  };

  const onSignOut = async () => {
    const drafts = await countOfflineDrafts(store);
    let warning: string | null = null;
    if (pending + drafts > 0) warning = unsyncedWarning(pending, drafts);
    else if (await holdsUncountedWork(store)) warning = UNSYNCED_COPY_WARNING;
    if (warning !== null && !window.confirm(warning)) return;
    try {
      await signOut.mutateAsync();
    } catch {
      window.alert(SIGN_OUT_FAILED);
    }
  };

  const cloudOrigin = env.VITE_CONVEX_SITE_URL;
  const cloudMode = resolveDisplayMode({ mode: "cloud" }, cloudOrigin, [cloudOrigin]);
  const workspaceRows: { id: string; name: string; current: boolean }[] = (workspaces ?? []).map(
    (workspace) => ({
      id: workspace.workspaceId,
      name: workspace.name,
      current: workspace.workspaceId === workspaceId,
    }),
  );
  if (!workspaceRows.some((workspace) => workspace.id === workspaceId)) {
    workspaceRows.unshift({ id: workspaceId, name: workspaceName, current: true });
  }
  const switcherGroups: SwitcherDeploymentGroup[] = [
    {
      id: "cloud",
      name: "Rumik Cloud",
      mode: cloudMode,
      hostLabel: cloudMode === "cloud" ? "Hosted by Rumik" : cloudOrigin,
      logoUrl: null,
      deploymentOrigin: cloudOrigin,
      email: user?.email ?? null,
      hasSession: true,
      workspaces: workspaceRows,
    },
  ];
  const selectWorkspace = (_deploymentId: string, targetId: string | null) => {
    const target = (workspaces ?? []).find((workspace) => workspace.workspaceId === targetId);
    if (target === undefined) return;
    void navigate({ to: "/w/$slug", params: { slug: target.slug } });
  };
  const switcher = (
    <WorkspaceSwitcher
      groups={switcherGroups}
      onSelect={selectWorkspace}
      onAdd={() => void navigate({ to: "/onboarding" })}
      onSettings={() => void navigate({ to: "/w/$slug/settings/general", params: { slug } })}
      overview={{
        label: "Workspace overview",
        onSelect: () => void navigate({ to: "/w/$slug/workspace", params: { slug } }),
      }}
      onSignOut={() => void onSignOut()}
    />
  );
  const workspaceHeader = (
    <div style={{ padding: "8px 8px 0" }}>
      <SidebarItem
        label={workspaceName}
        icon={<RumikMark size={18} />}
        selected={pathname === `${base}/workspace`}
        render={<Link to="/w/$slug/workspace" params={{ slug }} />}
      />
    </div>
  );

  const activeDocId =
    area === "docs" && search.tab !== "table" && typeof search.doc === "string" && search.doc !== ""
      ? search.doc
      : null;

  return (
    <NotesPanelHostContext.Provider value={notesHost}>
      <HomePanelSource isAdminOnWeb={isAdmin} onChange={setHomePanel} />
      <UnpublishedDocsCountSource onChange={setUnpublishedDocCount} />
      <NavShell
        panelHidden={isHomePage || (area === "docs" && docsPanelHidden)}
        stackOnPhone={area === "settings"}
        footer={
          <>
            <SessionEndedNotice />
            <WebUnpublishedStrip slug={slug} workspaceId={workspaceId} activeDocId={activeDocId} />
          </>
        }
        rail={{
          app: "web",
          area,
          areas: WEB_RAIL_AREAS,
          badges: { inbox: inbox.unreadCount, docs: unpublishedDocCount },
          badgeLabel: (areaId, count) =>
            areaId === "docs"
              ? `${count} ${count === 1 ? "document" : "documents"} with unpublished changes`
              : `${count} unread`,
          resolve: resolveArea,
          workspaceSwitcher: switcher,
          newMenu: {
            open: newMenuOpen,
            onOpenChange: setNewMenuOpen,
            teams: memberTeams.map((team) => ({ id: team.id, label: team.name })),
            contextTeamId: teamIdOnScreen ?? null,
            issueNote: newIssueNote,
            onIssue: (teamId) => {
              if (!isHomePage) return openNewIssue(teamKeyOf(teamId));
              setHomeNewIssueRequest((prev) => ({ teamId, seq: (prev?.seq ?? 0) + 1 }));
            },
            onDoc: createDoc,
            onNote: () => void createNote(),
          },
          onSearch: () => setMenuOpen(true),
          account: (
            <AccountMenu
              email={user?.email ?? ""}
              name={user?.name ?? ""}
              onPreferences={() => navigate({ to: "/w/$slug/preferences", params: { slug } })}
              onSignOut={() => void onSignOut()}
            />
          ),
        }}
        panel={{
          model,
          resolve: resolvePanel,
          header: workspaceHeader,
          onUnpinPin: (pinId) => prefs.removePin(pinId),
          footer: (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8 }}>
              <PrivateDraftEntry slug={slug} liveTeams={teams} />
              <SyncFooter />
            </div>
          ),
          slots: {
            settings: <WebSettingsPanel slug={slug} isAdmin={isAdmin} teams={settingsTeams} />,
            "docs-explorer": (
              <DocsPanel
                slug={slug}
                workspaceId={workspaceId}
                {...(docsLocation?.teamKey === undefined ? {} : { teamKey: docsLocation.teamKey })}
              />
            ),
            "notes-list": (
              <div
                ref={setNotesHost}
                style={{
                  display: "flex",
                  flex: "1 1 auto",
                  flexDirection: "column",
                  minHeight: 0,
                  width: "100%",
                }}
              />
            ),
          },
        }}
      >
        <HomeShellContext.Provider
          value={{
            teams: memberTeams,
            pins: homePanel.pins,
            resetToken: homeResetToken,
            newIssueRequest: homeNewIssueRequest,
            openNewMenu: () => setNewMenuOpen(true),
            openPin,
          }}
        >
          {children}
        </HomeShellContext.Provider>
      </NavShell>
      <WorkspaceCommandMenu
        slug={slug}
        workspaceId={workspaceId}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        onCreateIssue={createIssue}
        onNewMenu={() => setNewMenuOpen(true)}
      />
    </NotesPanelHostContext.Provider>
  );
}
