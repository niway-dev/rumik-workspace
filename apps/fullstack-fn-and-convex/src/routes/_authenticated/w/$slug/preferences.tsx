import { createFileRoute } from "@tanstack/react-router";

import { PreferencesScreen } from "@/components/preferences/preferences-screen";

export const Route = createFileRoute("/_authenticated/w/$slug/preferences")({
  component: PreferencesScreen,
});
