import { useNavigate } from "@tanstack/react-router";
import { DeveloperSettingsView } from "@rumik/web-ui";

import { WebSettingsPage } from "@/components/settings/web-settings-page";

export default function DeveloperPage({ slug }: { slug: string }) {
  const navigate = useNavigate();
  return (
    <WebSettingsPage page="developer">
      <DeveloperSettingsView
        onReplayOnboarding={() => void navigate({ to: "/dev/onboarding", search: { from: slug } })}
      />
    </WebSettingsPage>
  );
}
