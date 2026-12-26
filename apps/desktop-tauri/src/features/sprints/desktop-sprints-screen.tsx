import { typeScale } from "@rumik/tokens/type.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { useTranslations } from "@rumik/i18n";
import { useTeamOverview, useTeamSprints } from "@rumik/sync-react";
import { SprintsPanel, type SprintDraft } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useIsOnline } from "@/features/directory/directory-support";
import { useSprintsPanelCopy, useSprintErrorMessage } from "@rumik/i18n/ui";

const styles = stylex.create({
  title: { fontSize: typeScale.h3, fontWeight: 600, margin: "0 0 12px" },
});

type Props = { workspaceId: string; teamId: string };

/** The desktop's Sprints screen: the team's name over the sprints panel. */
export function DesktopSprintsScreen({ workspaceId, teamId }: Props) {
  const t = useTranslations("sprints");
  const overview = useTeamOverview({ teamId }, { agents: undefined });

  if (overview.state === "syncing") return null;
  if (overview.state === "missing") {
    return <p style={{ margin: 0, padding: 24 }}>{t("teamNotFound")}</p>;
  }
  const { team, viewer } = overview;

  return (
    <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0, padding: "14px 16px" }}>
      <h1 {...stylex.props(styles.title)}>{t("title", { team: team.name })}</h1>
      <DesktopSprintsPanel
        workspaceId={workspaceId}
        teamId={teamId}
        canManage={viewer.isLead || viewer.isAdmin}
      />
    </div>
  );
}

/**
 * A team's sprints on the desktop: the rows come from the replica (`useTeamSprints`); the writes are
 * direct online mutations, because the server numbers a sprint and checks that its dates do not
 * overlap. Offline, the list still reads and the buttons say a connection is needed.
 */
export function DesktopSprintsPanel({
  workspaceId,
  teamId,
  canManage,
  hideZone,
}: Props & {
  canManage: boolean;
  /** Leaves out the line naming the zone, for a page that says it elsewhere. */
  hideZone?: boolean;
}) {
  const t = useTranslations("sprints");
  const tTeam = useTranslations("settingsTeam");
  const client = useConvexClient();
  const online = useIsOnline();
  const { ready, zone, sprints, defaultDates } = useTeamSprints(teamId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sprintError = useSprintErrorMessage();
  const copy = useSprintsPanelCopy();

  /** Resolves `true` when the write went through; a refusal is shown and resolves `false`. */
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    if (!online) {
      setError(t("offline"));
      return false;
    }
    setBusy(true);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(sprintError(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!ready) {
    // Offline, a team that never synced will not arrive: say why instead of loading forever.
    return (
      <p aria-busy={online} role="status">
        {online ? t("loading") : tTeam("offlineRead")}
      </p>
    );
  }
  return (
    <SprintsPanel
      sprints={sprints}
      zone={zone}
      {...(hideZone === undefined ? {} : { hideZone })}
      defaultDraft={{ name: null, ...defaultDates }}
      canManage={canManage}
      busy={busy}
      error={error}
      copy={copy}
      onCreate={(draft: SprintDraft) =>
        run(() =>
          client.mutation(api.sprints.createSprint, {
            workspaceId,
            operationId: newLogicalId(),
            teamId,
            startsOn: draft.startsOn,
            endsOn: draft.endsOn,
            ...(draft.name === null ? {} : { name: draft.name }),
          }),
        )
      }
      onUpdate={(id, draft) =>
        run(() =>
          client.mutation(api.sprints.updateSprint, {
            workspaceId,
            operationId: newLogicalId(),
            sprintId: id,
            name: draft.name,
            startsOn: draft.startsOn,
            endsOn: draft.endsOn,
          }),
        )
      }
      onArchive={(id) =>
        void run(() =>
          client.mutation(api.sprints.archiveSprint, {
            workspaceId,
            operationId: newLogicalId(),
            sprintId: id,
          }),
        )
      }
      onClose={(id, carryTo) =>
        void run(() =>
          client.mutation(api.sprints.closeSprint, {
            workspaceId,
            operationId: newLogicalId(),
            sprintId: id,
            carryTo,
          }),
        )
      }
    />
  );
}
