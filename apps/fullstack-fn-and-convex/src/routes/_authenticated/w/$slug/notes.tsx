import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { WebNotesScreen } from "@/components/notes/notes-screen";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";

export type NotesSearch = { note?: string };

export const Route = createFileRoute("/_authenticated/w/$slug/notes")({
  validateSearch: (search: Record<string, unknown>): NotesSearch =>
    typeof search.note === "string" && search.note !== "" ? { note: search.note } : {},
  component: WorkspaceNotesPage,
});

function WorkspaceNotesPage() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <WebNotesScreen
      workspaceId={workspace.workspaceId}
      noteId={search.note ?? null}
      onNavigate={(noteId) =>
        void navigate({
          to: "/w/$slug/notes",
          params: { slug },
          search: { note: noteId ?? undefined },
        })
      }
    />
  );
}
