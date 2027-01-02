import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { OnboardingFlowView, type OnboardingFlowViewProps } from "@rumik/web-ui";
import { buildJoinLink, ByocError } from "@rumik/application/byoc";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { env } from "@/env/client";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { trackEvent } from "@/lib/telemetry";

export type OnboardingFlowProps = Pick<
  OnboardingFlowViewProps,
  "sessionName" | "email" | "onSignOut" | "hasWorkspaces" | "step"
> & {
  /** `?workspace=`: the slug of the workspace this flow already created, when it resumes. */
  workspaceSlug?: string;
};

function browserHost() {
  return typeof window === "undefined" ? "rumik.app" : window.location.host;
}

function browserOrigin() {
  return typeof window === "undefined" ? "http://localhost" : window.location.origin;
}

/**
 * The web adapter over the shared onboarding view: Convex queries and mutations, router
 * navigation (`?workspace=<slug>&step=<id>` resume and the workspace on Done), and toast errors.
 * The flow itself lives in `@rumik/web-ui` so the desktop app runs the same component.
 */
export function OnboardingFlow({
  sessionName = "",
  email,
  onSignOut,
  hasWorkspaces = false,
  workspaceSlug,
  step: resumeStep,
}: OnboardingFlowProps) {
  const navigate = useNavigate();
  const runCreateWorkspace = useMutation(api.workspaces.createWorkspace);
  const createWorkspace = async (input: Parameters<typeof runCreateWorkspace>[0]) => {
    const created = await runCreateWorkspace(input);
    trackEvent("workspace_created");
    return created;
  };
  const createTeam = useMutation(api.teams.createTeam);
  const createInvitation = useMutation(api.invitations.createInvitation);
  const updatePrefs = useMutation(api.memberPrefs.updateMemberPrefs);
  const [host] = useState(browserHost);
  const [origin] = useState(browserOrigin);

  const mine = useQuery(api.workspaces.listMyWorkspaces, workspaceSlug ? {} : "skip");
  const resumeId = mine?.find((row) => row.slug === workspaceSlug)?.workspaceId;
  const resumed = useQuery(
    api.workspaces.getWorkspace,
    resumeId !== undefined ? { workspaceId: resumeId } : "skip",
  );
  const teams = useQuery(
    api.teams.listTeams,
    resumeId !== undefined ? { workspaceId: resumeId } : "skip",
  );
  const githubSetup = useQuery(
    api.github.getSetupStatus,
    resumeStep === "github" && resumeId !== undefined ? { workspaceId: resumeId } : "skip",
  );

  return (
    <OnboardingFlowView
      app="web"
      sessionName={sessionName}
      email={email}
      onSignOut={onSignOut}
      hasWorkspaces={hasWorkspaces}
      step={resumeStep}
      host={host}
      webUrl={origin}
      siteUrl={env.VITE_CONVEX_SITE_URL}
      inviteLinkForToken={(token) =>
        buildJoinLink({ serverOrigin: env.VITE_CONVEX_SITE_URL, token })
      }
      resumeWorkspace={resumed}
      teams={teams}
      githubSetup={githubSetup}
      actions={{ createWorkspace, createTeam, createInvitation, updateGettingStarted: updatePrefs }}
      onNotify={(message) => toast.error(message)}
      describeError={(error) => {
        if (error instanceof ByocError) return { message: error.message };
        const data = errorData(error);
        return data?.field === undefined
          ? { message: errorMessage(error) }
          : { message: errorMessage(error), field: data.field };
      }}
      onNavigateStep={(slug, step) => {
        void navigate({
          to: "/onboarding",
          search: { workspace: slug, step },
          replace: true,
        });
      }}
      onComplete={({ slug }) => void navigate({ to: "/w/$slug", params: { slug } })}
      onBackToWorkspaces={() => void navigate({ to: "/" })}
    />
  );
}
