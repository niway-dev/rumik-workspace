import { useState, type ReactNode } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { SettingsGroup, WorkspaceGeneralSettings } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import type { SettingsShell } from "../settings-shell";
import { useSettingsWrites } from "./team-frame";

/** The workspace's name, address and time zone, from the replica; admins save them field by field. */
export function DesktopWorkspaceGeneral({
  workspaceId,
  workspace,
  canEdit,
  overview,
}: {
  workspaceId: string;
  workspace: SettingsShell["workspace"];
  canEdit: boolean;
  /** The way to the Workspace page, which has no row of its own in the sidebar. */
  overview: ReactNode;
}) {
  const client = useConvexClient();
  const { copy, save } = useSettingsWrites();
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const update = (patch: { name?: string; timezone?: string }) =>
    save(() => client.mutation(api.workspaces.updateWorkspace, { workspaceId, ...patch }));

  return (
    <>
      <WorkspaceGeneralSettings
        name={workspace.name ?? ""}
        slug={workspace.slug ?? ""}
        timezone={workspace.timezone ?? "UTC"}
        deviceZone={deviceZone}
        canEdit={canEdit}
        onSaveName={(name) => update({ name })}
        onSaveTimeZone={(timezone) => update({ timezone })}
        copy={copy.workspace}
      />
      <SettingsGroup title={copy.more} scope="workspace">
        {overview}
      </SettingsGroup>
    </>
  );
}
