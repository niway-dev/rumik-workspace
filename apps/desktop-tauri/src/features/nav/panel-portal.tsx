import { createPortal } from "react-dom";
import type { ReactNode } from "react";

/**
 * Where a screen draws its list inside the shared panel. `undefined` means the screen is not in the
 * shell (a test or a standalone mount) and draws the list itself; `null` means the shell has the
 * panel slot but its element is not attached yet; an element is the slot to draw into.
 */
export type PanelHost = HTMLElement | null | undefined;

/**
 * Draws `children` into the panel's slot. The Docs and Notes screens keep owning their list's
 * state (filter, search, create) and only change where it appears: the panel is the explorer's
 * and the notes list's home, the screen keeps the editor. A portal keeps React's tree, so context
 * and event bubbling stay the screen's.
 */
export function PanelPortal({ host, children }: { host: HTMLElement | null; children: ReactNode }) {
  return host === null ? null : createPortal(children, host);
}
