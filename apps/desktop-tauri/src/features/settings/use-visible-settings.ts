import { useMemo } from "react";
import { useReplicaRows, useWorkspaceDirectory } from "@rumik/sync-react";
import { visibleSettings, type SettingsViewer, type VisibleSettings } from "@rumik/web-ui";
import { useSettingsCopy } from "./settings-copy";
import type { SettingsShell } from "./settings-shell";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Signed out there is no role and no team: only the pages of this device are listed. */
export function useSignedOutSettings(): VisibleSettings {
  const { registry } = useSettingsCopy();
  return useMemo(
    () =>
      visibleSettings({
        app: "desktop",
        signedIn: false,
        role: null,
        teams: [],
        copy: registry,
      }),
    [registry],
  );
}

/**
 * What the signed-in viewer can open, and what the pages read from the workspace. An admin sees
 * every team, a member their own.
 */
export function useSignedInSettings(): {
  visible: VisibleSettings;
  data: Pick<SettingsShell, "syncing" | "workspaceId" | "workspace" | "teams">;
} {
  const { registry } = useSettingsCopy();
  const directory = useWorkspaceDirectory({ agents: undefined });
  const row = useReplicaRows("workspaces")?.[0];
  const ready = directory.state === "ready" ? directory : null;

  const teams: SettingsViewer["teams"] =
    ready?.teams.map((team) => ({
      id: team.id,
      key: team.key,
      name: team.name,
      canManage:
        ready.viewer.isAdmin || team.leads.some((lead) => lead.id === ready.viewer.memberId),
      isMember: team.join === "member",
    })) ?? [];

  return {
    visible: visibleSettings({
      app: "desktop",
      signedIn: true,
      role: ready?.viewer.role ?? null,
      teams,
      copy: registry,
    }),
    data: {
      syncing: ready === null,
      workspaceId: row?.id ?? null,
      workspace: {
        name: text(row?.data.name),
        slug: text(row?.data.slug),
        timezone: text(row?.data.timezone),
        issuePrefix: text(row?.data.issuePrefix),
        branchNameTemplate: text(row?.data.branchNameTemplate),
      },
      teams:
        ready?.teams.map((team) => ({
          id: team.id,
          key: team.key,
          name: team.name,
          ...(typeof team.description === "string" && team.description !== ""
            ? { description: team.description }
            : {}),
          memberCount: team.memberCount,
        })) ?? [],
    },
  };
}
