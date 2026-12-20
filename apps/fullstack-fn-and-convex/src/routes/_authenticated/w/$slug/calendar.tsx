import { createFileRoute } from "@tanstack/react-router";

import { CalendarScreen } from "@/components/calendar/calendar-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export const Route = createFileRoute("/_authenticated/w/$slug/calendar")({
  validateSearch: (search: Record<string, unknown>): { sprint?: string } =>
    typeof search.sprint === "string" && search.sprint !== "" ? { sprint: search.sprint } : {},
  component: WorkspaceCalendarPage,
});

function WorkspaceCalendarPage() {
  const { slug } = Route.useParams();
  const { sprint } = Route.useSearch();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <CalendarScreen slug={slug} workspaceId={workspace.workspaceId} sprintId={sprint} />;
}
