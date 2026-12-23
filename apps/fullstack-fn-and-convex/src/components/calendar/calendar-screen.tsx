import { useMutation } from "convex/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { useCalendar } from "@rumik/sync-react";
import { PageHeader, SprintCalendar, type SprintCarryTo } from "@rumik/web-ui";

import { PageBody } from "@/components/page";
import { useCanReachServer } from "@/hooks/use-online";
import { sprintErrorMessage } from "@/lib/convex-errors";

type Props = {
  slug: string;
  workspaceId: string;
  /** The sprint whose detail is open: the `?sprint=` of the URL, which the panel's rows set too. */
  sprintId: string | undefined;
};

/**
 * Every team's sprints on the same dates. The lanes come from the replica (`useCalendar`), so the
 * screen draws offline; closing and starting are direct online mutations, as on the Sprints screen,
 * because the server checks the caller's role and that the dates do not overlap. The selected
 * sprint lives in the URL so a reload, Back and the panel's rows all agree on it.
 */
export function CalendarScreen({ slug, workspaceId, sprintId }: Props) {
  const calendar = useCalendar();
  const navigate = useNavigate();
  const updateSprint = useMutation(api.sprints.updateSprint);
  const closeSprint = useMutation(api.sprints.closeSprint);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useCanReachServer();

  const run = async (action: () => Promise<unknown>, success: string) => {
    setError(null);
    if (!online) {
      setError("You're offline. Sprint changes need a connection.");
      return;
    }
    setBusy(true);
    try {
      await action();
      toast.success(success);
    } catch (failure) {
      setError(sprintErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  const labelOf = (id: string) =>
    calendar.state === "ready"
      ? (calendar.lanes.flatMap((lane) => lane.sprints).find((sprint) => sprint.id === id)?.label ??
        "Sprint")
      : "Sprint";

  const select = (next: string | null) =>
    void navigate({
      to: "/w/$slug/calendar",
      params: { slug },
      search: { sprint: next ?? undefined },
    } as never);

  return (
    <>
      <PageHeader title="Calendar" />
      <PageBody>
        {calendar.state === "syncing" ? (
          <p aria-busy role="status">
            Loading sprints
          </p>
        ) : calendar.lanes.length === 0 ? (
          <p>You are not in a team yet, so there are no sprints to show.</p>
        ) : (
          <SprintCalendar
            lanes={calendar.lanes}
            selectedSprintId={sprintId ?? null}
            onSelect={select}
            busy={busy}
            error={error}
            onClose={(id: string, carryTo: SprintCarryTo) =>
              void run(
                () =>
                  closeSprint({ workspaceId, operationId: newLogicalId(), sprintId: id, carryTo }),
                `Closing ${labelOf(id)}`,
              )
            }
            onStart={(id, startsOn) =>
              void run(
                () =>
                  updateSprint({
                    workspaceId,
                    operationId: newLogicalId(),
                    sprintId: id,
                    startsOn,
                  }),
                `${labelOf(id)} starts ${startsOn}`,
              )
            }
          />
        )}
      </PageBody>
    </>
  );
}
