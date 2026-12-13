import { createFileRoute } from "@tanstack/react-router";

import { MyDayScreen } from "@/components/my-day/my-day-screen";

export const Route = createFileRoute("/_authenticated/w/$slug/today")({
  component: TodayPage,
});

function TodayPage() {
  const { slug } = Route.useParams();
  return <MyDayScreen slug={slug} view="today" />;
}
