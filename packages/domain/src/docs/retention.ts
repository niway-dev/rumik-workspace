/**
 * How long a closed draft (published or discarded) stays recoverable, counted from the changeset's
 * `updatedAt`, which is its closing time.
 */
export const CLOSED_DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
