import { useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { useReplicaRows, useSyncStatus } from "@rumik/sync-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  WorkspaceSwitcher,
  type SwitcherCopy,
  type SwitcherDeploymentGroup,
} from "@rumik/web-ui";
import {
  useAccountIdentity,
  useCloseProfile,
  useWorkspaceActions,
} from "@/features/account/account-actions";
import { clearLastProfile, writeLastWorkspace } from "@/features/account/account-storage";
import { useDesktopProfile } from "@/features/sync/desktop-sync-provider";
import { useServers } from "@/features/servers/servers-context";
import { profileDisplayMode } from "@/features/servers/pre-session-state";
import { serverHost, type ServerProfile } from "@/lib/server-profile";

export type DesktopSwitcherInput = {
  readonly profiles: readonly ServerProfile[];
  readonly activeServerId: string | null;
  readonly trustedCloudOrigin: string;
  readonly sessionStatus: Readonly<Record<string, boolean>>;
  readonly currentWorkspaceId: string;
  readonly currentWorkspaceName: string | null;
  readonly activeEmail: string | null;
  readonly hostedByRumik: string;
};

/** Builds the switcher's deployment groups from the registry profiles and the active replica. */
export function buildDesktopSwitcherGroups(input: DesktopSwitcherInput): SwitcherDeploymentGroup[] {
  return input.profiles.map((profile) => {
    const mode = profileDisplayMode(profile, input.trustedCloudOrigin);
    const active = profile.id === input.activeServerId;
    const workspaces = (profile.cachedWorkspaces ?? []).map((workspace) => ({
      id: workspace.workspaceId,
      name:
        active &&
        workspace.workspaceId === input.currentWorkspaceId &&
        input.currentWorkspaceName !== null
          ? input.currentWorkspaceName
          : workspace.name,
      current: active && workspace.workspaceId === input.currentWorkspaceId,
    }));
    if (
      active &&
      input.currentWorkspaceName !== null &&
      !workspaces.some((workspace) => workspace.id === input.currentWorkspaceId)
    ) {
      workspaces.push({
        id: input.currentWorkspaceId,
        name: input.currentWorkspaceName,
        current: true,
      });
    }
    return {
      id: profile.id,
      name: profile.label,
      mode,
      hostLabel: mode === "cloud" ? input.hostedByRumik : serverHost(profile),
      logoUrl: profile.logoUrl ?? null,
      deploymentOrigin: profile.convexSiteUrl,
      email: active
        ? (input.activeEmail ?? profile.lastEmail ?? null)
        : (profile.lastEmail ?? null),
      hasSession: active ? true : input.sessionStatus[profile.id] === true,
      workspaces,
    };
  });
}

/**
 * The desktop adapter for the rail switcher: reads the registry, session status and active replica,
 * and turns a selection into a same-deployment workspace switch or a profile switch. It owns no
 * copy beyond the translated strings passed to the shared component.
 */
export function DesktopWorkspaceSwitcher({ onSettings }: { onSettings: () => void }) {
  const servers = useServers();
  const desktopProfile = useDesktopProfile();
  const workspaceRows = useReplicaRows("workspaces");
  const identity = useAccountIdentity();
  const workspaceActions = useWorkspaceActions();
  const closeProfile = useCloseProfile();
  const { pending } = useSyncStatus();
  const [confirming, setConfirming] = useState(false);
  const t = useTranslations("workspaceSwitcher");
  const workspaceName =
    typeof workspaceRows?.[0]?.data.name === "string" ? workspaceRows[0].data.name : null;
  const currentWorkspaceId = desktopProfile.workspaceId;

  const copy: SwitcherCopy = {
    caption: t("caption"),
    addWorkspace: t("addWorkspace"),
    workspaceSettings: t("workspaceSettings"),
    signIn: t("signIn"),
    currentWorkspace: t("currentWorkspace"),
    switchWorkspace: (name) => t("switchWorkspace", { name }),
    signOut: (name) => t("signOut", { name }),
  };

  const groups: SwitcherDeploymentGroup[] =
    servers === null || servers.profiles.length === 0
      ? [
          {
            id: "default",
            name: t("hostedByRumik"),
            mode: "cloud",
            hostLabel: t("hostedByRumik"),
            logoUrl: null,
            deploymentOrigin: desktopProfile.deploymentUrl,
            email: identity?.email ?? null,
            hasSession: true,
            workspaces: [
              {
                id: currentWorkspaceId,
                name: workspaceName ?? "Workspace",
                current: true,
              },
            ],
          },
        ]
      : buildDesktopSwitcherGroups({
          profiles: servers.profiles,
          activeServerId: servers.activeServerId,
          trustedCloudOrigin: servers.trustedCloudOrigin,
          sessionStatus: servers.sessionStatus,
          currentWorkspaceId,
          currentWorkspaceName: workspaceName,
          activeEmail: identity?.email ?? null,
          hostedByRumik: t("hostedByRumik"),
        });

  const select = (deploymentId: string, workspaceId: string | null) => {
    if (workspaceId !== null) {
      writeLastWorkspace(workspaceId, deploymentId);
      // Switching deployments can remember a workspace from a different account than the stale
      // cached profile; drop that cached user so an offline launch never labels the replica wrongly.
      if (servers !== null && deploymentId !== servers.activeServerId) {
        clearLastProfile(deploymentId);
      }
    }
    if (servers === null) {
      if (workspaceId !== null && workspaceId !== currentWorkspaceId) {
        workspaceActions?.switchWorkspace(workspaceId);
      }
      return;
    }
    if (deploymentId === servers.activeServerId) {
      if (workspaceId !== null && workspaceId !== currentWorkspaceId) {
        workspaceActions?.switchWorkspace(workspaceId);
      }
      return;
    }
    servers.selectProfile(deploymentId);
  };

  const signOut = () => {
    if (closeProfile === null) return;
    if (pending > 0) {
      setConfirming(true);
      return;
    }
    void closeProfile();
  };
  const confirmSignOut = () => {
    setConfirming(false);
    if (closeProfile !== null) void closeProfile();
  };

  return (
    <>
      <WorkspaceSwitcher
        groups={groups}
        onSelect={select}
        onAdd={() => servers?.openJoin()}
        onSettings={onSettings}
        onSignOut={signOut}
        copy={copy}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("unsyncedTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("unsyncedBody", { count: pending })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmSignOut}>{t("signOutAnyway")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
