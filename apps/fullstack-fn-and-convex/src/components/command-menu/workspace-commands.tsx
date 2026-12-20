import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { FilePlus, FileSearch, SquarePen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CommandMenu,
  currentOs,
  isNewIssueKey,
  menuShortcuts,
  useCommandRegistry,
  type MenuShortcut,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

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
 * screen but still loading). With no team to go to, nothing is queued.
 */
export function useOpenNewIssue(slug: string, workspaceId: string): () => void {
  const registry = useCommandRegistry();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  return useCallback(() => {
    const teamKey = teamKeyOfPath(pathname, slug) ?? teams?.find((team) => team.isMember)?.key;
    if (registry?.request("new-issue", { wait: teamKey !== undefined }) === true) return;
    if (teamKey === undefined) return;
    // Already there: navigating again would only reset the layout to the board.
    if (pathname.startsWith(`/w/${slug}/team/${encodeURIComponent(teamKey)}/issues`)) return;
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey },
      search: { layout: "board", peek: undefined },
    });
  }, [registry, pathname, slug, teams, navigate]);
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
 * The workspace's Cmd/Ctrl+K menu and the `C` key, one listener for the whole app (the docs
 * screens have none). The team issues screen claims `C` first with its own handler.
 */
export function WorkspaceCommandMenu({
  slug,
  workspaceId,
  open: controlledOpen,
  onOpenChange,
}: {
  slug: string;
  workspaceId: string;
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
  const registry = useCommandRegistry();
  const navigate = useNavigate();
  const openNewIssue = useOpenNewIssue(slug, workspaceId);

  const openNewIssueRef = useRef(openNewIssue);
  openNewIssueRef.current = openNewIssue;
  const registryRef = useRef(registry);
  registryRef.current = registry;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isNewIssueKey(event)) {
        event.preventDefault();
        // On a docs screen `C` means New doc: the explorer registered a handler for it.
        if (registryRef.current?.request("new-doc", { wait: false }) === true) return;
        openNewIssueRef.current();
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (event.repeat) return;
      setOpen(openRef.current ? false : !otherDialogOpen());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const searchDocs = () => {
    if (registry?.request("search-docs") === true) return;
    void navigate({
      to: "/w/$slug/docs",
      params: { slug },
      search: { doc: undefined, tab: "editor" },
    });
  };

  // Off the docs screens nothing handles `new-doc`: go to the docs, where the explorer takes the
  // request as soon as it mounts.
  const createDoc = () => {
    if (registry?.request("new-doc") === true) return;
    void navigate({
      to: "/w/$slug/docs",
      params: { slug },
      search: { doc: undefined, tab: "editor" },
    });
  };

  return (
    <CommandMenu
      open={open}
      onOpenChange={setOpen}
      useResults={useMenuResults}
      commands={[
        {
          id: "new-issue",
          label: "Create new issue",
          icon: <SquarePen size={14} />,
          keys: ["C"],
          run: openNewIssue,
        },
        {
          id: "new-doc",
          label: "Create new doc",
          icon: <FilePlus size={14} />,
          run: createDoc,
        },
        {
          id: "search-docs",
          label: "Search documents",
          icon: <FileSearch size={14} />,
          run: searchDocs,
        },
      ]}
      shortcuts={WEB_SHORTCUTS}
    />
  );
}
