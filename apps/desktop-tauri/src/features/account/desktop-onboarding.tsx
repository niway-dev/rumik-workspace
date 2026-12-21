import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { OnboardingFlowView, type OnboardingWorkspace, type StepId } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData, errorMessage } from "@rumik/convex-api/convex/lib/errors";

import styles from "./account.module.css";

export type DesktopOnboardingProps = {
  /** The signed-in person's name, the default for "Your name". */
  sessionName: string;
  /** The signed-in account shown in the header; `null` when the session has none. */
  email: string | null;
  /** The active server's web app URL, used for invitation and settings links. */
  webUrl: string;
  /** The active server's Convex site URL, used by the CLI and MCP snippets. */
  siteUrl: string;
  /** The account already has a workspace: this creates an extra one, with a way back. */
  hasWorkspaces: boolean;
  /** Ends the session; the flow's Sign out calls it. */
  onSignOut: () => Promise<void>;
  /** Back to the picker, offered when the account already has workspaces. */
  onBack?: () => void;
  /** Done → Open your workspace: the gate opens the newly created workspace. */
  onComplete: (workspace: { workspaceId: string; slug: string }) => void;
};

function hostOf(webUrl: string): string {
  try {
    return new URL(webUrl).host;
  } catch {
    return webUrl !== "" ? webUrl : "app.rumik.dev";
  }
}

/**
 * The desktop adapter over the shared onboarding flow: Convex queries and mutations over the
 * account's existing client, local step state instead of a URL, and an inline error notice
 * (the app has no toast host). Done hands the new workspace id to the gate.
 */
export function DesktopOnboarding({
  sessionName,
  email,
  webUrl,
  siteUrl,
  hasWorkspaces,
  onSignOut,
  onBack,
  onComplete,
}: DesktopOnboardingProps) {
  const createWorkspaceMutation = useMutation(api.workspaces.createWorkspace);
  const createTeamMutation = useMutation(api.teams.createTeam);
  const createInvitationMutation = useMutation(api.invitations.createInvitation);
  const updatePrefsMutation = useMutation(api.memberPrefs.updateMemberPrefs);

  const [step, setStep] = useState<StepId>("welcome");
  const [slug, setSlug] = useState<string | undefined>(undefined);
  const [createdWorkspaceId, setCreatedWorkspaceId] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);

  const web = webUrl.replace(/\/+$/, "");
  const mine = useQuery(api.workspaces.listMyWorkspaces, slug === undefined ? "skip" : {});
  const resumeId = createdWorkspaceId ?? mine?.find((row) => row.slug === slug)?.workspaceId;
  const resumed = useQuery(
    api.workspaces.getWorkspace,
    resumeId === undefined ? "skip" : { workspaceId: resumeId },
  );
  const teams = useQuery(
    api.teams.listTeams,
    resumeId === undefined ? "skip" : { workspaceId: resumeId },
  );

  return (
    <>
      {notice === null ? null : (
        <div role="alert" className={styles.onboardingNotice}>
          <span>{notice}</span>
          <button type="button" className={styles.linkButton} onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      <OnboardingFlowView
        app="desktop"
        sessionName={sessionName}
        email={email ?? undefined}
        onSignOut={onSignOut}
        hasWorkspaces={hasWorkspaces}
        workspaceSlug={slug}
        step={step}
        host={hostOf(web)}
        webUrl={web}
        siteUrl={siteUrl}
        inviteOrigin={web}
        resumeWorkspace={resumed as OnboardingWorkspace | undefined}
        teams={teams}
        actions={{
          createWorkspace: async (input) => {
            const result = await createWorkspaceMutation(input);
            setCreatedWorkspaceId(result.workspaceId);
            return result;
          },
          createTeam: (input) => createTeamMutation(input),
          createInvitation: (input) => createInvitationMutation(input),
          updateGettingStarted: (input) => updatePrefsMutation(input),
        }}
        onNotify={(message) => setNotice(message)}
        describeError={(error) => {
          const data = errorData(error);
          return data?.field === undefined
            ? { message: errorMessage(error) }
            : { message: errorMessage(error), field: data.field };
        }}
        onNavigateStep={(nextSlug, nextStep) => {
          setSlug(nextSlug);
          setStep(nextStep);
        }}
        onComplete={onComplete}
        onBackToWorkspaces={hasWorkspaces ? onBack : undefined}
      />
    </>
  );
}
