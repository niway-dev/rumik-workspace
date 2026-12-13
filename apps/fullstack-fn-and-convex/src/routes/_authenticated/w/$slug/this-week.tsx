import { createFileRoute } from "@tanstack/react-router";

import { MyDayScreen } from "@/components/my-day/my-day-screen";

export const Route = createFileRoute("/_authenticated/w/$slug/this-week")({
  component: ThisWeekPage,
});

function ThisWeekPage() {
  const { slug } = Route.useParams();
  return <MyDayScreen slug={slug} view="this-week" />;
}
