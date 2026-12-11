/** Lowercase, runs of non `[a-z0-9]` become `-`, cut to 32 characters, edge dashes trimmed. */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
}
