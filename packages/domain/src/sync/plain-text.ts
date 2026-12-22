/** The title and the spoken lines of a `recordingBlock` node, in reading order. */
export function recordingWords(node: unknown): string[] {
  const attrs = (node as { attrs?: { title?: unknown; lines?: unknown } } | null)?.attrs;
  const words: string[] = [];
  if (typeof attrs?.title === "string") words.push(attrs.title);
  if (Array.isArray(attrs?.lines)) {
    for (const line of attrs.lines as { speaker?: unknown; text?: unknown }[]) {
      const speaker = line?.speaker;
      if (typeof speaker === "string" && speaker !== "me" && speaker !== "them") {
        words.push(speaker);
      }
      if (typeof line?.text === "string") words.push(line.text);
    }
  }
  return words.filter((word) => word !== "");
}

/**
 * The plain text of a ProseMirror document, for search indexing: a depth-first walk that
 * concatenates every `text` node, adds a space after each block and each `hardBreak`, then
 * collapses whitespace. A `recordingBlock` keeps its words in its attributes: its title and each
 * line's text are read, with the speaker's name unless it is `me` or `them`. Mirrors the Rust
 * core's `plain_text`.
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
    if (record.type === "recordingBlock") {
      for (const part of recordingWords(value)) out.push(part, " ");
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
