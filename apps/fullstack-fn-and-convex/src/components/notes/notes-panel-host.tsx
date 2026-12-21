import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Where the web Notes screen draws its list inside the rail panel. `undefined` means the screen is
 * mounted standalone (a test) and draws the list itself; `null` means the shell has the slot but
 * its element is not attached yet; an element is the slot to draw into.
 */
export const NotesPanelHostContext = createContext<HTMLElement | null | undefined>(undefined);

export function useNotesPanelHost(): HTMLElement | null | undefined {
  return useContext(NotesPanelHostContext);
}

/** Draws the Notes list into the shell panel slot when one is mounted. */
export function NotesPanelPortal({ children }: { children: ReactNode }) {
  const host = useNotesPanelHost();
  if (host === undefined || host === null) return null;
  return createPortal(children, host);
}
