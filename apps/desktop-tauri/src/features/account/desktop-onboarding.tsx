import { useMutation, useQueries, useQuery, type RequestForQueries } from "convex/react";
import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { FunctionReturnType } from "convex/server";
import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { OnboardingFlowView, type StepId } from "@rumik/web-ui";
import { buildJoinLink, ByocError } from "@rumik/application/byoc";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";

import styles from "./account.module.css";
import { useErrorMessage } from "@rumik/i18n/ui";

const toast = stylex.create({
  notice: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: `color-mix(in oklab, ${v5.danger} 35%, transparent)`,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    bottom: "16px",
    boxShadow: v5.shadow,
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.label,
    gap: "12px",
    left: "50%",
    maxWidth: "min(32rem, calc(100vw - 32px))",
    padding: "10px 14px",
    position: "fixed",
    transform: "translateX(-50%)",
    zIndex: layers.toast,
  },
});

/** The gate keeps the flow's position across a transient auth/offline unmount. */
export type OnboardingProgress = {
  userId?: string;
  step: StepId;
  slug?: string;
  createdWorkspaceId?: string;
  /** The flow left its welcome step, created a workspace or had a request in flight; sticky. */
  touched?: boolean;
};

export function initialOnboardingProgress(userId?: string): OnboardingProgress {
  return { step: "welcome", ...(userId === undefined ? {} : { userId }) };
}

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
  /** Position in the flow, owned by the gate so a remount resumes the workspace. */
  progress: OnboardingProgress;
  onProgressChange: Dispatch<SetStateAction<OnboardingProgress>>;
  /** Ends the session; the flow's Sign out calls it. */
  onSignOut: () => Promise<void>;
  /** Back to the picker, offered when the account already has workspaces. */
  onBack?: () => void;
  /** Done → Open your workspace: the gate opens the newly created workspace. */
  onComplete: (workspace: { workspaceId: string; slug: string }) => void;
};

function hostOf(webUrl: string): string {
  if (webUrl === "") return "";
  try {
    return new URL(webUrl).host;
  } catch {
    return webUrl;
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
  progress,
  onProgressChange,
  onSignOut,
  onBack,
  onComplete,
}: DesktopOnboardingProps) {
  const errorMessage = useErrorMessage();
  const createWorkspaceMutation = useMutation(api.workspaces.createWorkspace);
  const createTeamMutation = useMutation(api.teams.createTeam);
  const createInvitationMutation = useMutation(api.invitations.createInvitation);
  const updatePrefsMutation = useMutation(api.memberPrefs.updateMemberPrefs);
  const { step, slug, createdWorkspaceId } = progress;
  // The account this render belongs to. A mutation that outlives a sign-out resolves into a
  // closure that still holds it, so its late progress update can be told apart and dropped.
  const owner = progress.userId;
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
  // Best effort through `useQueries`: `docs/features/github-integration.md`, Decisions.
  const githubQueries = useMemo(() => {
    const queries: RequestForQueries = {};
    if (step === "github" && resumeId !== undefined) {
      queries.setup = { query: api.github.getSetupStatus, args: { workspaceId: resumeId } };
    }
    return queries;
  }, [step, resumeId]);
  const githubAnswer: FunctionReturnType<typeof api.github.getSetupStatus> | Error | undefined =
    useQueries(githubQueries).setup;
  const githubSetup = githubAnswer instanceof Error ? undefined : githubAnswer;

  return (
    <>
      {notice === null ? null : (
        <div role="alert" {...stylex.props(toast.notice)}>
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
        step={step}
        host={hostOf(web)}
        webUrl={web}
        siteUrl={siteUrl}
        inviteLinkForToken={(token) => buildJoinLink({ serverOrigin: siteUrl, token })}
        resumeWorkspace={resumed}
        teams={teams}
        githubSetup={githubSetup}
        actions={{
          createWorkspace: (input) => createWorkspaceMutation(input),
          createTeam: (input) => createTeamMutation(input),
          createInvitation: (input) => createInvitationMutation(input),
          updateGettingStarted: (input) => updatePrefsMutation(input),
        }}
        onNotify={(message) => setNotice(message)}
        describeError={(error) => {
          if (error instanceof ByocError) return { message: error.message };
          const data = errorData(error);
          return data?.field === undefined
            ? { message: errorMessage(error) }
            : { message: errorMessage(error), field: data.field };
        }}
        onNavigateStep={(nextSlug, nextStep, nextWorkspaceId) => {
          onProgressChange((prev) =>
            owner !== undefined && prev.userId !== owner
              ? prev
              : {
                  ...prev,
                  slug: nextSlug,
                  step: nextStep,
                  ...(nextWorkspaceId === undefined ? {} : { createdWorkspaceId: nextWorkspaceId }),
                },
          );
        }}
        onTouchedChange={(touched) => {
          // Sticky: a remounted view starts at Welcome and reports false, which must not clear
          // the gate's record that a workspace was in flight. Sign-out and the yield reset it.
          if (!touched) return;
          onProgressChange((prev) =>
            prev.touched === true || (owner !== undefined && prev.userId !== owner)
              ? prev
              : { ...prev, touched: true },
          );
        }}
        onComplete={onComplete}
        onBackToWorkspaces={hasWorkspaces ? onBack : undefined}
      />
    </>
  );
}
