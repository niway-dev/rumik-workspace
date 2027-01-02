import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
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
import { checklistView, type GettingStarted } from "@rumik/domain/onboarding";
import { useGettingStarted } from "@rumik/sync-react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceAgents } from "@/components/directory/directory-support";

/**
 * Which items live data already shows as done: another member or a pending invitation, any issue
 * in the member's teams, an active agent in the workspace, a GitHub installation. The queries run
 * while the stored list is incomplete, hidden or not, so the header's Setup count stays right; they
 * stop once every item is done.
 */
function useDerivedItems(
  workspaceId: string,
  enabled: boolean,
  isAdmin: boolean,
  hasIssues: boolean | undefined,
): GettingStartedDerived {
  const args = enabled ? { workspaceId } : "skip";
  const members = useQuery(convexQuery(api.members.listMembers, args));
  // Only an owner or admin may list invitations; for anyone else the members list decides.
  const invitations = useQuery(
    convexQuery(api.invitations.listInvitations, enabled && isAdmin ? { workspaceId } : "skip"),
  );
  const agents = useWorkspaceAgents(workspaceId, enabled);
  const setup = useQuery(convexQuery(api.github.getSetupStatus, args));
  return {
    invite: (members.data?.length ?? 0) > 1 || (invitations.data?.length ?? 0) > 0,
    issue: hasIssues === true,
    agent: (agents?.length ?? 0) > 0,
    github: setup.data?.installation != null,
  };
}

function failed(error: unknown) {
  toast.error(error instanceof Error ? error.message : "Could not save. Try again.");
}

/**
 * Home's Setup button and the dialog it opens: the header shows "Setup done/total" while the stored
 * list has work left, and hides when it is done, hidden or absent.
 */
export function useWebSetup({
  slug,
  workspaceId,
  isAdmin,
  hasIssues,
  onNewIssue,
}: {
  slug: string;
  workspaceId: string;
  /** An owner or admin: only they may list pending invitations. */
  isAdmin: boolean;
  /** Whether Home sees any issue in the member's teams; `undefined` while Home syncs. */
  hasIssues: boolean | undefined;
  onNewIssue: () => void;
}): { setup?: HomeScreenSetup; dialog: ReactNode; listAbsent: boolean } {
  const { state, update } = useGettingStarted();
  const copy = useUiCopy().gettingStarted;
  const progress = state.status === "ready" ? state.progress : null;
  const derived = useDerivedItems(
    workspaceId,
    progress !== null && !checklistView(progress).complete,
    isAdmin,
    hasIssues,
  );
  const navigate = useNavigate();
  const view = progress === null ? null : checklistView(progress, derived);
  useGettingStartedLatch(view, update);
  const shown = progress !== null && view !== null && !progress.hidden && !view.complete;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);
  const listAbsent = state.status === "absent";
  if (!shown || progress === null || view === null) return { dialog: null, listAbsent };

  const go = (place: GettingStartedPlace) => {
    setOpen(false);
    switch (place) {
      case "workspace":
        return void navigate({ to: "/w/$slug/workspace", params: { slug } });
      case "teams":
        return void navigate({ to: "/w/$slug/teams", params: { slug } });
      case "invite":
        return void navigate({ to: "/w/$slug/settings/members", params: { slug } });
      case "issue":
        return onNewIssue();
      case "agent":
        return void navigate({ to: "/w/$slug/settings/agents", params: { slug } });
      case "github":
        return void navigate({ to: "/w/$slug/settings/integrations", params: { slug } });
    }
  };

  return {
    listAbsent,
    setup: {
      label: `Setup ${view.doneCount}/${view.total}`,
      onClick: () => setOpen(true),
    },
    dialog: (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
          </DialogHeader>
          <GettingStartedPanel
            app="web"
            progress={progress}
            derived={derived}
            update={update}
            onOpen={go}
            onFailed={failed}
          />
        </DialogContent>
      </Dialog>
    ),
  };
}

/** Whether the member still has board tips to see, and how to dismiss them for good. */
export function useBoardTips(): { active: boolean; dismiss: () => void } {
  const { state, update } = useGettingStarted();
  const progress: GettingStarted | null = state.status === "ready" ? state.progress : null;
  return {
    active: progress !== null && !progress.boardTipsDone,
    dismiss: () => void update({ boardTipsDone: true }).catch(failed),
  };
}
