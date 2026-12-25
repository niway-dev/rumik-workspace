import { Navigate, createFileRoute, useLocation } from "@tanstack/react-router";

import { TeamGeneral } from "@/components/team-settings/team-general";
import { TeamSettingsPage } from "@/components/team-settings/team-settings-page";
import { teamSettingsRedirectOf } from "@/lib/settings/settings-nav";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings/")({
  component: Page,
});

function Page() {
  const { slug, teamKey } = Route.useParams();
  const hash = useLocation({ select: (location) => location.hash });
  // `#team-labels` and the like named a section of this address before each had its own page.
  const moved = teamSettingsRedirectOf(slug, teamKey, hash);
  if (moved !== null) return <Navigate {...moved} replace />;
  return (
    <TeamSettingsPage slug={slug} teamKey={teamKey} page="team-general">
      {(context) => <TeamGeneral {...context} />}
    </TeamSettingsPage>
  );
}
