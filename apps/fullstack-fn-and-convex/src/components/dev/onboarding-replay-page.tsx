import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { OnboardingReplay } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import type { DevOnboardingExitTarget } from "@/lib/dev/onboarding-route";

export default function OnboardingReplayPage({
  exitTarget,
}: {
  exitTarget: DevOnboardingExitTarget;
}) {
  const navigate = useNavigate();
  const isAuthenticated = useRouteContext({
    strict: false,
    select: (context) => context.isAuthenticated === true,
  });
  const { data: user } = useQuery(
    convexQuery(api.auth.getCurrentUser, isAuthenticated ? {} : "skip"),
  );
  const [host] = useState(() => window.location.host);

  return (
    <OnboardingReplay
      app="web"
      host={host}
      sessionName={user?.name ?? ""}
      email={user?.email}
      onNotify={(message) => toast(message)}
      onExit={() => void navigate(exitTarget)}
    />
  );
}
