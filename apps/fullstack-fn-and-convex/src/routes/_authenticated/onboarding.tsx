import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";

export const Route = createFileRoute("/_authenticated/onboarding")({
  component: OnboardingPage,
});

function OnboardingPage() {
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  return <OnboardingWizard sessionName={user?.name ?? ""} />;
}
