/**
 * The plain text of a ProseMirror document, for search indexing: a depth-first walk that
 * concatenates every `text` node, adds a space after each block and each `hardBreak`, then
 * collapses whitespace. Mirrors the Rust core's `plain_text`.
 */
export function plainTextOf(node: unknown): string {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    const record = value as { type?: unknown; text?: unknown; content?: unknown };
    if (record.type === "text") {
      if (typeof record.text === "string") out.push(record.text);
      return;
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) walk(child);
      out.push(" ");
    }
    if (record.type === "hardBreak") out.push(" ");
  };
  walk(node);
  return out
    .join("")
    .split(/\s+/)
    .filter((word) => word !== "")
    .join(" ");
}
