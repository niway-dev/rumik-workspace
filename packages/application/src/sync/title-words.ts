/**
 * Folds `text` the way both local stores and the desktop FTS5 query do: strip diacritics,
 * lowercase, split into maximal runs of letters and digits. A title matches a query when every
 * query word is a prefix of some title word. Latin scripts only (the shared fixture).
 */
export function titleWords(text: string): string[] {
  return (
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
