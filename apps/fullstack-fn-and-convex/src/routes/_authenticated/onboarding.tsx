import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { useSignOut } from "@/hooks/use-session";

export const Route = createFileRoute("/_authenticated/onboarding")({
  component: OnboardingPage,
});

/**
 * Onboarding is also reached from the sidebar's "Create workspace", so it always shows which
 * account is signed in and offers Sign out: a wrong account is the usual reason there is no
 * workspace here. No replica is open on this route, so there is nothing local to empty first.
 */
function OnboardingPage() {
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const signOut = useSignOut();
  return (
    <OnboardingWizard
      sessionName={user?.name ?? ""}
      email={user?.email}
      onSignOut={() => signOut.mutateAsync()}
      hasWorkspaces={(workspaces?.length ?? 0) > 0}
    />
  );
}
