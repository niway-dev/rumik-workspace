import { useEffect, useMemo, useState } from "react";
import type { SyncStatus as EngineStatus } from "@rumik/application/sync";
import { useReplicaRows, useReplicaScopes, useSyncStatus } from "@rumik/sync-react";
import { AppShell, RumikSidebar, SyncStatus, TeamMark, type SidebarSection } from "@rumik/web-ui";
import { AccountMenu } from "@/features/account/account-menu";
import { TeamIssuesScreen } from "./team-issues-screen";
import { countOpen, lookups } from "./replica-view";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The engine's state as the sidebar footer shows it; `rejected > 0` overrides every state. */
export function footerStateOf(status: EngineStatus): {
  state: "synced" | "syncing" | "offline" | "conflict";
  label: string;
} {
  if (status.rejected > 0) {
    const need = status.rejected === 1 ? "needs" : "need";
    return {
      state: "conflict",
      label: `${plural(status.rejected, "change", "changes")} ${need} attention`,
    };
  }
  switch (status.state) {
    case "syncing":
      return { state: "syncing", label: "Syncing…" };
    case "offline":
      return {
        state: "offline",
        label:
          status.pending > 0
            ? `Offline — ${plural(status.pending, "change", "changes")} waiting`
            : "Offline",
      };
    case "error":
      return status.errorCode === "UNAUTHENTICATED"
        ? { state: "offline", label: "Signed out" }
        : { state: "conflict", label: "Sync error" };
    case "idle":
      return { state: "synced", label: "Synced" };
  }
}

const lastTeamKey = (workspaceId: string) => `rumik.lastTeam:${workspaceId}`;

function readLastTeam(workspaceId: string): string | null {
  try {
    return localStorage.getItem(lastTeamKey(workspaceId));
  } catch {
    return null;
  }
}

/** The signed-in desktop screen: the v5 sidebar over the replica's warm teams, and one team's issues. */
export function DesktopShell() {
  const status = useSyncStatus();
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const issues = useReplicaRows("issues");
  const statuses = useReplicaRows("statuses");
  const [chosen, setChosen] = useState<string | null>(null);

  const workspace = workspaces?.[0] ?? null;
  const workspaceId = workspace?.id ?? "";

  const warmTeams = useMemo(() => {
    const warm = new Set(scopes?.warm ?? []);
    return (teams ?? [])
      .filter((team) => warm.has(`team:${team.id}`))
      .sort((a, b) => String(a.data.key ?? "").localeCompare(String(b.data.key ?? "")));
  }, [teams, scopes]);

  // The team is latched once it is chosen: a team the server takes away keeps its screen, which
  // says so, instead of the app jumping to another team under the member's hands.
  // Wait for the workspace row: the stored team is keyed by the workspace id, and latching the
  // first team before it is known would drop the member's own choice.
  const stored = workspace === null ? null : readLastTeam(workspaceId);
  const initial =
    workspace === null
      ? null
      : ((warmTeams.find((team) => team.id === stored) ?? warmTeams[0])?.id ?? null);
  useEffect(() => {
    if (chosen === null && initial !== null) setChosen(initial);
  }, [chosen, initial]);
  const currentId = chosen ?? initial;

  const ctx = useMemo(
    () => lookups({ statuses: statuses ?? [], labels: [], members: [] }),
    [statuses],
  );

  const select = (id: string) => {
    setChosen(id);
    try {
      localStorage.setItem(lastTeamKey(workspaceId), id);
    } catch {
      // Storage may be unavailable; the choice then lasts for this session only.
    }
  };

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
  const { state, label } = footerStateOf(status);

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
              <SyncStatus state={state} label={label} />
              <AccountMenu />
            </>
          }
        />
      }
    >
      {scopes === undefined || teams === undefined ? null : currentId !== null ? (
        <TeamIssuesScreen key={currentId} teamId={currentId} workspace={workspace} />
      ) : warmTeams.length === 0 ? (
        <p style={{ margin: 0, padding: 24 }}>You are not in any team yet.</p>
      ) : null}
    </AppShell>
  );
}
