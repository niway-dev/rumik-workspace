import { createFileRoute } from "@tanstack/react-router";

import { TeamStatuses } from "@/components/team-settings/team-catalogs";
import { TeamSettingsPage } from "@/components/team-settings/team-settings-page";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings/statuses")({
  component: Page,
});

function Page() {
  const { slug, teamKey } = Route.useParams();
  return (
    <TeamSettingsPage slug={slug} teamKey={teamKey} page="team-statuses">
      {(context) => <TeamStatuses {...context} />}
    </TeamSettingsPage>
  );
}
