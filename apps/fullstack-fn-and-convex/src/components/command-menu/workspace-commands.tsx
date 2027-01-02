import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CommandMenu,
  currentOs,
  isCreateIssueKey,
  isNewMenuKey,
  matchesShortcut,
  menuShortcuts,
  PENDING_MS,
  useCommandHandler,
  useCommandRegistry,
  type MenuShortcut,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { useOnline } from "@/lib/docs/use-online";

import { useCreatePrivateDoc } from "./use-create-private-doc";
import { useMenuResults } from "./use-menu-results";

/** Every shortcut the web app handles, for the command menu's list (the registry's table). */
export const WEB_SHORTCUTS: MenuShortcut[] = menuShortcuts("web", currentOs());

/** The team the URL is on (`/w/<slug>/team/<KEY>/…`), if any. */
export function teamKeyOfPath(pathname: string, slug: string): string | undefined {
  const prefix = `/w/${slug}/team/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const key = pathname.slice(prefix.length).split("/")[0];
  return key === undefined || key === "" ? undefined : decodeURIComponent(key);
}

/**
 * Opens the New issue modal: the team issues screen handles the request when it is mounted;
 * otherwise this goes to the issues of the team in the URL, or the first team the member is in,
 * and the request runs once that screen mounts (or enables its handler, when it is already on
 * screen but still loading). With no team to go to, nothing is queued. The New menu passes the
 * key of the team it resolved (the one on screen, the member's only team, or the one picked).
 */
export function useOpenNewIssue(slug: string, workspaceId: string): (teamKey?: string) => void {
  const registry = useCommandRegistry();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  // A team other than the one on screen: the request waits until the URL is on that team, so the
  // issues screen of the team being left never answers it.
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  useEffect(() => {
    if (waitingFor === null || teamKeyOfPath(pathname, slug) !== waitingFor) return;
    setWaitingFor(null);
    registry?.request("new-issue", { wait: true });
  }, [waitingFor, pathname, slug, registry]);
  useEffect(() => {
    if (waitingFor === null) return;
    const timer = setTimeout(() => setWaitingFor(null), PENDING_MS);
    return () => clearTimeout(timer);
  }, [waitingFor]);
  return useCallback(
    (chosenTeamKey?: string) => {
      const onScreen = teamKeyOfPath(pathname, slug);
      const teamKey = chosenTeamKey ?? onScreen ?? teams?.find((team) => team.isMember)?.key;
      const elsewhere = chosenTeamKey !== undefined && chosenTeamKey !== onScreen;
      if (!elsewhere && registry?.request("new-issue", { wait: teamKey !== undefined }) === true) {
        return;
      }
      if (teamKey === undefined || teamKey === "") return;
      // Already there: navigating again would only reset the layout to the board.
      if (
        !elsewhere &&
        pathname.startsWith(`/w/${slug}/team/${encodeURIComponent(teamKey)}/issues`)
      ) {
        return;
      }
      if (elsewhere) setWaitingFor(chosenTeamKey);
      void navigate({
        to: "/w/$slug/team/$teamKey/issues",
        params: { slug, teamKey },
        search: { layout: "board", peek: undefined },
      });
    },
    [registry, pathname, slug, teams, navigate],
  );
}

/**
 * Opens the New doc flow: the docs explorer handles the request when it is mounted; elsewhere
 * this goes to the docs, where the explorer takes the request as soon as it mounts.
 */
export function useCreateDoc(slug: string): () => void {
  const registry = useCommandRegistry();
  const navigate = useNavigate();
  return useCallback(() => {
    if (registry?.request("new-doc") === true) return;
    void navigate({
      to: "/w/$slug/docs",
      params: { slug },
      search: { doc: undefined, tab: "editor" },
    });
  }, [registry, navigate, slug]);
}

/** True while a dialog other than the command menu is open: Cmd/Ctrl+K then does nothing. */
function otherDialogOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"]:not([data-command-menu]), [role="alertdialog"], [aria-modal="true"]:not([data-command-menu])',
    ) !== null
  );
}

/**
 * The workspace's Cmd/Ctrl+K menu plus the app's bare shortcuts: `C` creates an issue and `N`
 * opens the rail's New menu. One listener for the whole app; the registry's guard keeps both quiet
 * in fields, editors, menus and dialogs, and the capture-phase area matcher claims `G C` first.
 */
export function WorkspaceCommandMenu({
  slug,
  workspaceId,
  open: controlledOpen,
  onOpenChange,
  onCreateIssue,
  onNewMenu,
}: {
  slug: string;
  workspaceId: string;
  /** `C` creates an issue (the shell resolves the team). */
  onCreateIssue: () => void;
  /** `N` opens the rail's New menu. */
  onNewMenu: () => void;
  /** Controlled by the shell, so the rail's Search button opens the same menu. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const setOpen = useCallback((next: boolean) => {
    if (onOpenChangeRef.current === undefined) setOwnOpen(next);
    else onOpenChangeRef.current(next);
  }, []);
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const createDoc = useCreateDoc(slug);
  const navigate = useNavigate();
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const noTeam = teams !== undefined && !teams.some((team) => team.isMember);

  const onCreateIssueRef = useRef(onCreateIssue);
  onCreateIssueRef.current = onCreateIssue;
  const onNewMenuRef = useRef(onNewMenu);
  onNewMenuRef.current = onNewMenu;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isCreateIssueKey(event)) {
        event.preventDefault();
        onCreateIssueRef.current();
        return;
      }
      if (isNewMenuKey(event)) {
        event.preventDefault();
        onNewMenuRef.current();
        return;
      }
      if (!matchesShortcut("commandMenu", event, { app: "web", os: currentOs(), anyMod: true })) {
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      setOpen(openRef.current ? false : !otherDialogOpen());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  // A screen's own "Search docs" button opens this menu.
  useCommandHandler("open-command-menu", () => setOpen(true));
  const createPrivateDoc = useCreatePrivateDoc(slug, workspaceId);
  const online = useOnline();

  return (
    <CommandMenu
      open={open}
      onOpenChange={setOpen}
      useResults={useMenuResults}
      onCreatePrivateDoc={createPrivateDoc}
      online={online}
      commands={[
        {
          id: "new-doc",
          label: "Create new doc",
          icon: <Plus size={15} />,
          run: createDoc,
        },
        {
          id: "new-issue",
          label: "Create new issue",
          icon: <Plus size={15} />,
          keys: ["C"],
          ...(noTeam ? { disabled: true, path: "Create a team first" } : {}),
          run: () => openNewIssue(),
        },
        {
          id: "open-trash",
          label: "Open Trash",
          icon: <Trash2 size={15} />,
          run: () => void navigate({ to: "/w/$slug/trash", params: { slug } }),
        },
      ]}
      shortcuts={WEB_SHORTCUTS}
    />
  );
}
