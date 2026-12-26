import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { useTeamSprints } from "@rumik/sync-react";
import { PageHeader, SprintsPanel, type SprintDraft } from "@rumik/web-ui";

import { PageBody } from "@/components/page";
import { useCanReachServer } from "@/hooks/use-online";
import { sprintErrorMessage } from "@/lib/convex-errors";

type Props = {
  workspaceId: string;
  teamId: string;
  teamName: string;
  /** A team lead or an admin of the workspace: the server refuses anyone else. */
  canManage: boolean;
};

/**
 * A team's sprints: the rows come from the replica (`useTeamSprints`), the writes are direct online
 * mutations because the server numbers a sprint and checks that its dates do not overlap. A refusal
 * shows above the list; closing shows a toast, because the rollover finishes a moment later and
 * the sprint reads `Closing` until then.
 */
export function SprintsScreen({ teamName, ...props }: Props) {
  return (
    <>
      <PageHeader title={`${teamName} sprints`} />
      <PageBody>
        <TeamSprintsPanel {...props} />
      </PageBody>
    </>
  );
}

/** The team's sprints wired to the server, without a screen around them. */
export function TeamSprintsPanel({
  workspaceId,
  teamId,
  canManage,
  hideZone = false,
}: Omit<Props, "teamName"> & { hideZone?: boolean }) {
  const { ready, zone, sprints, defaultDates } = useTeamSprints(teamId);
  const createSprint = useMutation(api.sprints.createSprint);
  const updateSprint = useMutation(api.sprints.updateSprint);
  const archiveSprint = useMutation(api.sprints.archiveSprint);
  const closeSprint = useMutation(api.sprints.closeSprint);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useCanReachServer();

  /** Resolves `true` when the write went through; a refusal is shown and resolves `false`. */
  const run = async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setError(null);
    if (!online) {
      setError("You're offline. Sprint changes need a connection.");
      return false;
    }
    setBusy(true);
    try {
      await action();
      if (success !== undefined) toast.success(success);
      return true;
    } catch (failure) {
      setError(sprintErrorMessage(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const labelOf = (id: string) => sprints.find((sprint) => sprint.id === id)?.label ?? "Sprint";

  if (!ready) {
    return (
      <p aria-busy role="status">
        Loading sprints
      </p>
    );
  }
  return (
    <SprintsPanel
      sprints={sprints}
      zone={zone}
      defaultDraft={{ name: null, ...defaultDates }}
      canManage={canManage}
      hideZone={hideZone}
      busy={busy}
      error={error}
      onCreate={(draft: SprintDraft) =>
        run(() =>
          createSprint({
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
          updateSprint({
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
        void run(
          () => archiveSprint({ workspaceId, operationId: newLogicalId(), sprintId: id }),
          `${labelOf(id)} archived`,
        )
      }
      onClose={(id, carryTo) =>
        void run(
          () => closeSprint({ workspaceId, operationId: newLogicalId(), sprintId: id, carryTo }),
          `Closing ${labelOf(id)}`,
        )
      }
    />
  );
}
