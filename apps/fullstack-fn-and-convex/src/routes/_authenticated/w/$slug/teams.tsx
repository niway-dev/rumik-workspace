import { createFileRoute, redirect } from "@tanstack/react-router";

// "All teams" is the Teams section of the Workspace page now; old links and bookmarks land there.
export const Route = createFileRoute("/_authenticated/w/$slug/teams")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/w/$slug/workspace",
      params: { slug: params.slug },
      hash: "teams",
      replace: true,
    });
  },
});
