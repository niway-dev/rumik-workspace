// A `changesetOp` feed entry carries the op's `patch`, and with it a whole copy of the draft's
// text. These two read and empty that copy without touching the keys a retry or a cursor reads.

/**
 * The entry's patch without the op's own `patch`. A whole-row entry (it has an `id`) keeps an empty
 * one because it stands for a row; a replacement drops the key, so a device keeps the text it has.
 */
export function withoutDraftText(entryPatch: unknown): Record<string, unknown> {
  const { patch: _text, ...rest } = entryPatch as Record<string, unknown>;
  return typeof rest.id === "string" ? { ...rest, patch: {} } : rest;
}

export function holdsDraftText(entryPatch: unknown): boolean {
  const inner = (entryPatch as { patch?: unknown }).patch;
  return typeof inner === "object" && inner !== null && Object.keys(inner).length > 0;
}
