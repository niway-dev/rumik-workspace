import { createFileRoute } from "@tanstack/react-router";

import { TeamMembers } from "@/components/team-settings/team-members";
import { TeamSettingsPage } from "@/components/team-settings/team-settings-page";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings/members")({
  component: Page,
});

function Page() {
  const { slug, teamKey } = Route.useParams();
  return (
    <TeamSettingsPage slug={slug} teamKey={teamKey} page="team-members">
      {(context) => <TeamMembers {...context} />}
    </TeamSettingsPage>
  );
}
