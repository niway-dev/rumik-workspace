import { createFileRoute } from "@tanstack/react-router";

import { TeamLabels } from "@/components/team-settings/team-catalogs";
import { TeamSettingsPage } from "@/components/team-settings/team-settings-page";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings/labels")({
  component: Page,
});

function Page() {
  const { slug, teamKey } = Route.useParams();
  return (
    <TeamSettingsPage slug={slug} teamKey={teamKey} page="team-labels">
      {(context) => <TeamLabels {...context} />}
    </TeamSettingsPage>
  );
}
