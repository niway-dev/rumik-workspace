/**
 * The hand-over of a ticket proposal from a note to the team's issue screen. The issue dialog lives
 * there (it needs the team's statuses, labels and members), so the note leaves the proposal here
 * and opens the team; the screen takes it once, on mount. In memory only: a reload drops it, and
 * nothing is created until the member presses Create in that dialog.
 */
export type TicketPrefill = {
  teamId: string;
  title: string;
  /** A ProseMirror `doc`. */
  description: unknown;
  /** The issue priority code, 0 none … 4 low. */
  priority: 0 | 1 | 2 | 3 | 4;
  /** The note it came from, so the issue screen can say so. */
  noteId: string;
};

let pending: TicketPrefill | null = null;
const listeners = new Set<() => void>();

export function setTicketPrefill(value: TicketPrefill): void {
  pending = value;
  for (const listener of listeners) listener();
}

/** Takes the proposal for `teamId` (once); a proposal for another team stays where it is. */
export function takeTicketPrefill(teamId: string): TicketPrefill | null {
  if (pending === null || pending.teamId !== teamId) return null;
  const value = pending;
  pending = null;
  return value;
}

export function hasTicketPrefill(teamId: string): boolean {
  return pending !== null && pending.teamId === teamId;
}

export function onTicketPrefill(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
