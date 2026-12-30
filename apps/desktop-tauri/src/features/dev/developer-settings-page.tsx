import { useTranslations } from "@rumik/i18n";
import { DeveloperSettingsView } from "@rumik/web-ui";
import { useOpenOnboardingReplay } from "./onboarding-replay-context";

export default function DeveloperSettingsPage() {
  const t = useTranslations("settingsDesktop.developer");
  const openOnboardingReplay = useOpenOnboardingReplay();
  return (
    <DeveloperSettingsView
      copy={{
        flagsGroup: t("flagsGroup"),
        flagsEmpty: t("flagsEmpty"),
        onboardingGroup: t("onboardingGroup"),
        replayLabel: t("replayLabel"),
        replayHint: t("replayHint"),
        replayButton: t("replayButton"),
      }}
      onReplayOnboarding={openOnboardingReplay}
    />
  );
}
