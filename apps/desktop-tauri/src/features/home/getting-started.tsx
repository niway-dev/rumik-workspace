import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useTranslations } from "@rumik/i18n";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { checklistView } from "@rumik/domain/onboarding";
import { useErrorMessage } from "@rumik/i18n/ui";
import { useGettingStarted, useWorkspaceDirectory } from "@rumik/sync-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  GettingStartedPanel,
  useGettingStartedLatch,
  useUiCopy,
  type GettingStartedDerived,
  type GettingStartedPlace,
  type HomeScreenSetup,
} from "@rumik/web-ui";
import { useIsOnline } from "@/features/directory/directory-support";
import { useLiveQuery } from "@/features/docs/use-live-query";

/** Live answers the card adds to the stored list; offline, or once all is done, it asks nothing. */
function useDerivedItems(
  workspaceId: string,
  complete: boolean,
  hasIssues: boolean,
): GettingStartedDerived {
  const directory = useWorkspaceDirectory({ agents: undefined });
  const isAdmin = directory.state === "ready" && directory.viewer.isAdmin;
  const asks = useIsOnline() && !complete && workspaceId !== "";
  const args = asks ? { workspaceId } : "skip";
  const members = useLiveQuery(api.members.listMembers, args);
  const invitations = useLiveQuery(api.invitations.listInvitations, isAdmin ? args : "skip");
  const agents = useLiveQuery(api.agents.listWorkspaceAgents, args);
  const setup = useLiveQuery(api.github.getSetupStatus, args);
  return {
    invite: (members?.length ?? 0) > 1 || (invitations?.length ?? 0) > 0,
    issue: hasIssues,
    agent: (agents?.length ?? 0) > 0,
    github: setup?.installation != null,
  };
}

function useFailureToast() {
  const message = useErrorMessage();
  return (error: unknown) => void toast.error(message(error));
}

/**
 * The desktop Home's Setup button and the dialog it opens: the header shows "Setup done/total"
 * while the stored list has work left, and hides when it is done, hidden or absent. The dialog
 * owns the shared Getting started card.
 */
export function useDesktopSetup({
  workspaceId,
  hasIssues,
  onOpen,
}: {
  workspaceId: string;
  hasIssues: boolean;
  onOpen: (place: GettingStartedPlace) => void;
}): { setup?: HomeScreenSetup; dialog: ReactNode; listAbsent: boolean } {
  const t = useTranslations("home");
  const copy = useUiCopy().gettingStarted;
  const { state, update } = useGettingStarted();
  const ready = state.status === "ready";
  const progress = ready ? state.progress : null;
  const complete = progress !== null && checklistView(progress).complete;
  const derived = useDerivedItems(workspaceId, !ready || complete, hasIssues);
  const view = progress === null ? null : checklistView(progress, derived);
  useGettingStartedLatch(view, update);
  const shown = progress !== null && view !== null && !progress.hidden && !view.complete;
  const [open, setOpen] = useState(false);
  const onFailed = useFailureToast();
  const listAbsent = state.status === "absent";

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  if (!shown || progress === null || view === null) {
    return { dialog: null, listAbsent };
  }

  return {
    listAbsent,
    setup: {
      label: t("setupProgress", { done: view.doneCount, total: view.total }),
      onClick: () => setOpen(true),
    },
    dialog: (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
          </DialogHeader>
          <GettingStartedPanel
            app="desktop"
            progress={progress}
            derived={derived}
            update={update}
            onOpen={(place) => {
              setOpen(false);
              onOpen(place);
            }}
            onFailed={onFailed}
          />
        </DialogContent>
      </Dialog>
    ),
  };
}
