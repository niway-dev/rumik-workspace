import { useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaRows } from "@rumik/sync-react";
import { TeamGeneralSettings } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { SettingsFrame, useSettingsWrites, type TeamPageProps } from "./team-frame";

/** A team's General page, read from the replica and saved one field at a time. */
export function DesktopTeamGeneral({
  workspaceId,
  team,
  canManage,
  workspaceTimezone,
}: TeamPageProps & { workspaceTimezone: string }) {
  const client = useConvexClient();
  const { copy, error, run, save, clear } = useSettingsWrites();
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const row = useReplicaRows("teams")?.find((candidate) => candidate.id === team.id);
  const { description, timezone } = row?.data ?? {};

  const update = (patch: {
    name?: string;
    key?: string;
    description?: string;
    timezone?: string | null;
  }) => client.mutation(api.teams.updateTeam, { workspaceId, teamId: team.id, ...patch });

  return (
    <SettingsFrame error={error} onDismiss={clear}>
      <TeamGeneralSettings
        teamName={team.name}
        teamKey={team.key}
        description={typeof description === "string" ? description : ""}
        timezone={typeof timezone === "string" && timezone !== "" ? timezone : null}
        workspaceTimezone={workspaceTimezone}
        deviceZone={deviceZone}
        canRead
        canManage={canManage}
        onSaveName={(name) => save(() => update({ name }))}
        onSaveKey={(key) => save(() => update({ key }))}
        onSaveDescription={(description) => save(() => update({ description }))}
        onZoneChange={(timezone) => void run(() => update({ timezone }))}
        copy={copy.general}
      />
    </SettingsFrame>
  );
}
