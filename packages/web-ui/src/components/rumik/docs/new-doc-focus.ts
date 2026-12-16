/**
 * A doc created from the keyboard, the header or the explorer opens with its title focused. The
 * creator and the editor are different components (and the editor mounts only once the doc loads),
 * so the creator leaves a note here and the editor takes it when it mounts.
 */
const waiting = new Set<string>();

/** The next editor that mounts for `docId` focuses the title. */
export function markNewDocFocus(docId: string): void {
  waiting.add(docId);
}

/** True once for a doc marked by `markNewDocFocus`; the editor then focuses its title. */
export function consumeNewDocFocus(docId: string): boolean {
  return waiting.delete(docId);
}
