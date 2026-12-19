import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { NoteServer } from "@rumik/sync-react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

/** The live half of a note over the sync provider's own Convex client (never a second connection). */
export function useNoteServer(workspaceId: string): NoteServer {
  const client = useConvexClient();
  return useMemo<NoteServer>(
    () => ({
      isConnected: () => client.connectionState().isWebSocketConnected,
      getNoteBody: async (noteId) =>
        (await client.query(api.notes.getNoteBody, { workspaceId, noteId })) as {
          rev: number;
          headRev?: number;
          content: unknown;
        } | null,
      saveNoteBody: async ({ noteId, baseRev, content, operationId }) => {
        const saved = await client.mutation(api.notes.saveNoteBody, {
          workspaceId,
          operationId,
          noteId,
          baseRev,
          content,
        });
        return { rev: (saved as { rev: number }).rev };
      },
    }),
    [client, workspaceId],
  );
}
