import { useMemo, useState } from "react";
import { errorCopy } from "@rumik/convex-api/convex/lib/errors";
import { useRejected, useReplicaRows, useReplicaScopes, useSyncStatus } from "@rumik/sync-react";
import { AppShell, RumikSidebar, SyncFooter, TeamMark, type SidebarSection } from "@rumik/web-ui";
import { AccountMenu } from "@/features/account/account-menu";
import { SettingsPage } from "@/features/settings/settings-page";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { LeaveBar } from "@/features/tabs/leave-bar";
import { createTabId } from "@/features/tabs/tabs-storage";
import { TeamIssuesScreen, type DraftState } from "./team-issues-screen";
import { countOpen, lookups } from "./replica-view";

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

/**
 * The signed-in desktop screen: the v5 sidebar over the replica's warm teams, and the active
 * tab's screen. Only the active tab mounts (its team's issues or Settings), so an inactive tab
 * holds no editor, body reader or subscription. Where a tab is lives in the tab state; what the
 * whole workspace shares (draft mode) lives here.
 */
export function DesktopShell() {
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const issues = useReplicaRows("issues");
  const statuses = useReplicaRows("statuses");
  const { active, dispatch, scroll } = useDesktopTabs();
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

  const warmTeams = useMemo(() => {
    const warm = new Set(scopes?.warm ?? []);
    return (teams ?? [])
      .filter((team) => warm.has(`team:${team.id}`))
      .sort((a, b) => String(a.data.key ?? "").localeCompare(String(b.data.key ?? "")));
  }, [teams, scopes]);

  const location = active?.location ?? null;
  // A team the server takes away keeps its tab, which says so, instead of the app jumping to
  // another team under the member's hands.
  const currentId = location?.kind === "team-issues" ? location.teamId : null;

  const ctx = useMemo(
    () => lookups({ statuses: statuses ?? [], labels: [], members: [] }),
    [statuses],
  );

  const select = (id: string) =>
    dispatch({
      type: "go",
      // The layout is the member's, not the team's: it carries over to the next team.
      location: {
        kind: "team-issues",
        teamId: id,
        layout: location?.kind === "team-issues" ? location.layout : "list",
        peekIssueId: null,
      },
      id: createTabId(),
    });

  const sections: SidebarSection[] = [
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
          onClick: () => select(team.id),
        };
      }),
    },
  ];

  return (
    <AppShell
      fill
      sidebar={
        <RumikSidebar
          workspaceName={
            typeof workspace?.data.name === "string" ? workspace.data.name : "Workspace"
          }
          sections={sections}
          footer={
            <>
              <DesktopSyncFooter />
              <AccountMenu />
            </>
          }
        />
      }
    >
      <LeaveBar />
      {scopes === undefined || teams === undefined ? null : location?.kind === "settings" ? (
        <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0 }}>
          <SettingsPage />
        </div>
      ) : active !== null && location?.kind === "team-issues" ? (
        <TeamIssuesScreen
          key={`${active.tab.id}|${location.teamId}`}
          tabId={active.tab.id}
          teamId={location.teamId}
          layout={location.layout}
          peekId={location.peekIssueId}
          onLayoutChange={(layout) =>
            dispatch({ type: "replace", location: { ...location, layout } })
          }
          onPeekChange={(peekIssueId) =>
            dispatch({ type: "replace", location: { ...location, peekIssueId } })
          }
          scroll={scroll}
          workspace={workspace}
          draftState={draft}
        />
      ) : warmTeams.length === 0 ? (
        <p style={{ margin: 0, padding: 24 }}>You are not in any team yet.</p>
      ) : null}
    </AppShell>
  );
}
