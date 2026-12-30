import { lazy } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";

const DeveloperPage = import.meta.env.DEV
  ? lazy(() => import("../../../../../components/settings/developer-page"))
  : () => null;

export const Route = createFileRoute("/_authenticated/w/$slug/settings/developer")({
  beforeLoad: () => {
    if (import.meta.env.PROD) throw notFound();
  },
  component: DeveloperSettingsRoute,
});

function DeveloperSettingsRoute() {
  const { slug } = Route.useParams();
  return <DeveloperPage slug={slug} />;
}
