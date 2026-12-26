import { useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import { useWorkspaceDirectory } from "@rumik/sync-react";
import {
  Button,
  NewTeamDialog,
  SettingsPage as SettingsLayout,
  TeamsSettings,
  type SettingsPageCopy,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { SettingsFrame, useSettingsWrites } from "./team-frame";

/**
 * The workspace's teams, from the replica. Admins see every team and can add one; members see the
 * ones they are in.
 */
export function DesktopTeamsPage({
  workspaceId,
  title,
  description,
  pageCopy,
  target,
  targetKey,
  open,
}: {
  workspaceId: string;
  title: string;
  description?: string;
  pageCopy: SettingsPageCopy;
  target?: string | null;
  targetKey?: unknown;
  open(location: DesktopLocation): void;
}) {
  const client = useConvexClient();
  const { copy, error, run, clear } = useSettingsWrites();
  const directory = useWorkspaceDirectory({ agents: undefined });
  const [creating, setCreating] = useState(false);
  const ready = directory.state === "ready" ? directory : null;
  const isAdmin = ready?.viewer.isAdmin ?? false;

  const create = async (name: string, key: string) => {
    let refused: { name?: string; key?: string } | null = null;
    const sent = await run(async () => {
      try {
        await client.mutation(api.teams.createTeam, { workspaceId, name, key });
      } catch (failure) {
        const field = errorData(failure)?.field;
        if (field !== "name" && field !== "key") throw failure;
        refused = { [field]: copy.errorText(failure) };
      }
    });
    // `{}`: the refusal is already said, above the page and in the dialog.
    return sent ? refused : {};
  };

  return (
    <SettingsLayout
      title={title}
      description={description}
      copy={pageCopy}
      target={target}
      targetKey={targetKey}
      {...(isAdmin
        ? {
            action: (
              <Button size="sm" onClick={() => setCreating(true)}>
                <span aria-hidden>+</span>
                {copy.teams.newTeam}
              </Button>
            ),
          }
        : {})}
    >
      <SettingsFrame error={error} onDismiss={clear}>
        <TeamsSettings
          isAdmin={isAdmin}
          teams={ready?.teams
            .filter((team) => isAdmin || team.join === "member")
            .map((team) => ({
              id: team.id,
              key: team.key,
              name: team.name,
              leads: team.leads.map((lead) => lead.displayName).join(", "),
              members: team.memberCount,
            }))}
          renderTeamLink={(team, props) => (
            <a
              {...props}
              href={`#team-${team.id}`}
              onClick={(event) => {
                event.preventDefault();
                open({ kind: "settings", page: "team-general", teamId: team.id });
              }}
            />
          )}
          renderWorkspaceLink={(props) => (
            <a
              {...props}
              href="#workspace"
              onClick={(event) => {
                event.preventDefault();
                open({ kind: "workspace" });
              }}
            />
          )}
          copy={copy.teams}
        />
        {creating ? (
          <NewTeamDialog
            onCreate={create}
            onClose={() => {
              setCreating(false);
              clear();
            }}
            copy={copy.teams}
          />
        ) : null}
      </SettingsFrame>
    </SettingsLayout>
  );
}
