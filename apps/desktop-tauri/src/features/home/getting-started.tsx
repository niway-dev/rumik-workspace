import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { checklistView, type GettingStarted } from "@rumik/domain/onboarding";
import { useErrorMessage } from "@rumik/i18n/ui";
import { useGettingStarted, useWorkspaceDirectory } from "@rumik/sync-react";
import {
  GettingStartedPanel,
  GettingStartedReminder,
  type GettingStartedDerived,
  type GettingStartedPlace,
} from "@rumik/web-ui";
import { useIsOnline } from "@/features/directory/directory-support";
import { useLiveQuery } from "@/features/docs/use-live-query";

const styles = stylex.create({
  reminder: { display: { default: "block", ":empty": "none" }, padding: 8 },
});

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

type SectionProps = {
  workspaceId: string;
  hasIssues: boolean;
  onOpen: (place: GettingStartedPlace) => void;
};

/** The Getting started card on the desktop's Home, for a member who ran the first-run flow. */
export function DesktopGettingStarted(props: SectionProps) {
  const { state, update } = useGettingStarted();
  if (state.status !== "ready") return null;
  return <ReadyPanel {...props} progress={state.progress} update={update} />;
}

function ReadyPanel({
  workspaceId,
  hasIssues,
  onOpen,
  progress,
  update,
}: SectionProps & {
  progress: GettingStarted;
  update: ReturnType<typeof useGettingStarted>["update"];
}) {
  const derived = useDerivedItems(workspaceId, checklistView(progress).complete, hasIssues);
  return (
    <GettingStartedPanel
      app="desktop"
      progress={progress}
      derived={derived}
      update={update}
      onOpen={onOpen}
      onFailed={useFailureToast()}
    />
  );
}

/** The sidebar chip that brings the hidden card back. */
export function DesktopGettingStartedReminder({ onShow }: { onShow: () => void }) {
  const { state, update } = useGettingStarted();
  const onFailed = useFailureToast();
  if (state.status !== "ready") return null;
  return (
    <div {...stylex.props(styles.reminder)}>
      <GettingStartedReminder
        progress={state.progress}
        update={update}
        onShow={onShow}
        onFailed={onFailed}
      />
    </div>
  );
}
