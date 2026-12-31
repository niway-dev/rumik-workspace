import { createContext, useContext } from "react";

export const OnboardingReplayContext = createContext<() => void>(() => undefined);

/** Opens the developer onboarding replay; a no-op outside `App`. */
export function useOpenOnboardingReplay(): () => void {
  return useContext(OnboardingReplayContext);
}
