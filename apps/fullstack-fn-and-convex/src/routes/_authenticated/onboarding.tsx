import { createFileRoute } from "@tanstack/react-router";

// Placeholder so `_authenticated` has a child route (a layout without children
// is a leaf at "/" and conflicts with `index.tsx`). Issue 10 replaces this file
// with the create-workspace form.
export const Route = createFileRoute("/_authenticated/onboarding")({
  component: OnboardingPlaceholder,
});

function OnboardingPlaceholder() {
  return <p>Head to your workspace.</p>;
}
