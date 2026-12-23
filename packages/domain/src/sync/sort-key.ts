/**
 * Orders base62 fractional sort keys by UTF-16 code unit, the way the server and every SQLite
 * index do. `localeCompare` folds case and uses language rules, which reorders keys (`aZ` vs `aa`)
 * differently from the order stored in the database.
 */
export function compareSortKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
