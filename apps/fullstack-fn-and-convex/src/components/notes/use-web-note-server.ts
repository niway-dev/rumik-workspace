import { useConvex } from "convex/react";
import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { NoteServer } from "@rumik/sync-react";

/** The live half of a note over the web Convex client (`notes:getNoteBody`, `notes:saveNoteBody`). */
export function useWebNoteServer(workspaceId: string): NoteServer {
  const client = useConvex();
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
