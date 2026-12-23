/**
 * The form the server stores a doc's manual tags in (`validateDocTags` in convex-api): trimmed,
 * lowercased, deduplicated in order. A client that shows a tag before the server answers uses
 * this, so its pending list equals the stored one. It does not validate: an invalid tag is left
 * for the server to refuse.
 */
export function normalizeDocTags(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];
}
