/** The most issues one delete or restore mutation takes; a client splits a larger selection. */
export const MAX_TRASH_BATCH = 50;

/** How long an issue or doc stays in the Trash before it is due to be purged. */
export const TRASH_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** One row of the Trash screen: an issue or a doc that is archived or deleted. */
export type TrashItem = {
  kind: "issue" | "doc";
  id: string;
  /** `ENG-12` or `DOC-3`; `null` for an issue the server has not numbered yet. */
  key: string | null;
  title: string;
  /** Where it lived: a team, or a doc's scope and folders. */
  where: string;
  scopeKey: string;
  private: boolean;
  archivedAt: number;
  /** Set only while the item is in the Trash. */
  deletedAt?: number;
  /** The viewer can read it; `false` means they cannot restore or delete it. */
  writable: boolean;
  /**
   * The viewer may "Delete now": it is in the Trash, and either it is their own private doc or
   * they are a workspace admin who can write it. The server decides again.
   */
  purgeable: boolean;
};

/** What a delete or restore of several items did. A queued issue write counts as done. */
export type TrashOutcome = {
  done: number;
  failures: { kind: TrashItem["kind"]; id: string; label: string; reason: string }[];
};

/** Whole days since the item was deleted. */
export function trashDaysSince(deletedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - deletedAt) / DAY_MS));
}

/** Whole days left before the item is due to be purged, never below zero. */
export function trashDaysLeft(deletedAt: number, now: number): number {
  return Math.max(0, TRASH_RETENTION_DAYS - trashDaysSince(deletedAt, now));
}
