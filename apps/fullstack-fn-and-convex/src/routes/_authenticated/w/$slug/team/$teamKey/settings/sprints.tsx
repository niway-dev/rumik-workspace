import { createFileRoute } from "@tanstack/react-router";

import { TeamSprints } from "@/components/team-settings/team-sprints";
import { TeamSettingsPage } from "@/components/team-settings/team-settings-page";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings/sprints")({
  component: Page,
});

function Page() {
  const { slug, teamKey } = Route.useParams();
  return (
    <TeamSettingsPage slug={slug} teamKey={teamKey} page="team-sprints">
      {(context) => <TeamSprints {...context} />}
    </TeamSettingsPage>
  );
}
