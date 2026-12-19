import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { STEP_IDS, type StepId } from "@/components/onboarding/flow-model";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { useSignOut } from "@/hooks/use-session";

export type OnboardingSearch = { workspace?: string; step?: StepId };

/** `?workspace=<slug>&step=<id>` resumes the flow on a workspace it already created. */
export function parseOnboardingSearch(search: Record<string, unknown>): OnboardingSearch {
  const workspace = typeof search.workspace === "string" ? search.workspace : undefined;
  const step = STEP_IDS.find((id) => id === search.step);
  return {
    ...(workspace ? { workspace } : {}),
    ...(step ? { step } : {}),
  };
}

export const Route = createFileRoute("/_authenticated/onboarding")({
  validateSearch: parseOnboardingSearch,
  component: OnboardingPage,
});

/**
 * Onboarding is also reached from the sidebar's "Create workspace", so it always shows which
 * account is signed in and offers Sign out: a wrong account is the usual reason there is no
 * workspace here. No replica is open on this route, so the flow calls Convex directly.
 */
function OnboardingPage() {
  const search = Route.useSearch();
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const signOut = useSignOut();
  // A resumed flow already counts its own workspace; only another one offers the way back.
  const others = (workspaces ?? []).filter((row) => row.slug !== search.workspace);
  return (
    <OnboardingFlow
      sessionName={user?.name ?? ""}
      email={user?.email}
      onSignOut={() => signOut.mutateAsync()}
      hasWorkspaces={others.length > 0}
      workspaceSlug={search.workspace}
      step={search.step}
    />
  );
}
