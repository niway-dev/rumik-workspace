import { lazy } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { devOnboardingExitTarget, parseDevOnboardingSearch } from "@/lib/dev/onboarding-route";

const OnboardingReplayPage = import.meta.env.DEV
  ? lazy(() => import("../../components/dev/onboarding-replay-page"))
  : () => null;

/**
 * The onboarding replay, outside `_authenticated` (it opens no replica). Dev only: in a production build
 * the server runs `beforeLoad` and answers 404.
 */
export const Route = createFileRoute("/dev/onboarding")({
  ssr: !import.meta.env.DEV,
  validateSearch: parseDevOnboardingSearch,
  beforeLoad: () => {
    if (import.meta.env.PROD) throw notFound();
  },
  component: DevOnboardingRoute,
});

function DevOnboardingRoute() {
  const { from } = Route.useSearch();
  return <OnboardingReplayPage exitTarget={devOnboardingExitTarget(from)} />;
}
