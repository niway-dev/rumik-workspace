import { createFileRoute } from "@tanstack/react-router";

import { DocsPage } from "@/components/settings/docs-page";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/docs")({
  component: DocsPage,
});
