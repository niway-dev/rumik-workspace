/** The most results the search box shows. */
export const MAX_SEARCH_RESULTS = 50;

export type Searchable = { key: string | null; title: string; updatedAt: number };

/** Lowercased words: runs of letters and digits, so `sign-out` is `sign` and `out`. */
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/**
 * The issues whose title has, for every query word, a word that starts with it, or whose key the
 * whole query equals or starts (`rmk-12`, `RMK-1`). Case-insensitive. A blank query matches
 * nothing. Newest `updatedAt` first, at most `MAX_SEARCH_RESULTS`.
 */
export function searchIssues<T extends Searchable>(items: readonly T[], query: string): T[] {
  const queryWords = wordsOf(query);
  if (queryWords.length === 0) return [];
  const wholeQuery = query.trim().toLowerCase();
  return items
    .filter((item) => {
      if (item.key !== null && item.key.toLowerCase().startsWith(wholeQuery)) return true;
      const titleWords = wordsOf(item.title);
      return queryWords.every((word) => titleWords.some((candidate) => candidate.startsWith(word)));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SEARCH_RESULTS);
}
