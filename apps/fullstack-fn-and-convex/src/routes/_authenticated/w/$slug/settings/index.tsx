import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/w/$slug/preferences", params: { slug: params.slug }, replace: true });
  },
});
