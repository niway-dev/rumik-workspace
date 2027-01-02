import { useMemo, useRef, type ReactNode } from "react";
import { useNoteActions, useNotes, useReplicaRows } from "@rumik/sync-react";
import { useNoteServer } from "@/features/notes/use-note-server";
import { useReplicaKey } from "@/features/sync/desktop-sync-provider";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import { createTauriDictationApi } from "./dictation-api";
import { DictationProvider } from "./dictation-provider";

/** A ProseMirror doc of plain-text paragraphs: the first text of a continuation note. */
function paragraphsDoc(paragraphs: string[]) {
  return {
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}

/**
 * The signed-in shell's dictation: the real Tauri ports behind {@link DictationProvider}. It sits
 * under the tabs and the replica, so it can create a continuation note, open a note in the tab and
 * read the open replica's key. Leaving the shell (sign-out, a server switch) unmounts it.
 */
export function DesktopDictationProvider({ children }: { children: ReactNode }) {
  const api = useMemo(createTauriDictationApi, []);
  const replicaKey = useReplicaKey();
  const workspaces = useReplicaRows("workspaces");
  const workspaceId = workspaces?.[0]?.id ?? "";
  const notes = useNotes();
  const server = useNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const { active, dispatch } = useDesktopTabs();
  const location = active?.location ?? null;

  const latest = useRef({ replicaKey, notes, actions, location, dispatch });
  latest.current = { replicaKey, notes, actions, location, dispatch };

  return (
    <DictationProvider
      api={api}
      profileKey={() => latest.current.replicaKey}
      createContinuationNote={async (title, paragraphs) =>
        (await latest.current.actions.createNote({ title, content: paragraphsDoc(paragraphs) }))
          .noteId
      }
      openNote={(noteId) =>
        latest.current.dispatch({
          type: "focus",
          location: { kind: "notes", noteId },
          id: createTabId(),
        })
      }
      noteTitle={(noteId) => latest.current.notes?.find((note) => note.id === noteId)?.title ?? ""}
      isViewing={(noteId) =>
        latest.current.location?.kind === "notes" && latest.current.location.noteId === noteId
      }
    >
      {children}
    </DictationProvider>
  );
}
