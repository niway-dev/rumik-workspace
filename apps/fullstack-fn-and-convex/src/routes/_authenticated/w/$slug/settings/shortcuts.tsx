import { createFileRoute } from "@tanstack/react-router";

import { ShortcutsPage } from "@/components/settings/shortcuts-page";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/shortcuts")({
  component: ShortcutsPage,
});
