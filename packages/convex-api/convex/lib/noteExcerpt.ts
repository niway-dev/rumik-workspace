import { recordingWords } from "@rumik/domain/sync";

/** The sidebar preview of a note: at most this many characters of plain text. */
export const MAX_NOTE_EXCERPT = 240;

/**
 * The text of a ProseMirror node tree in reading order. A text node is taken as is; any other node
 * (a block, a hard break, a mention) ends with one space, which the collapse below folds. A
 * recording's words are in its attributes.
 */
function collectText(node: unknown, out: string[]): void {
  if (typeof node !== "object" || node === null) return;
  const { type, text, content } = node as { type?: unknown; text?: unknown; content?: unknown };
  if (type === "recordingBlock") {
    for (const word of recordingWords(node)) out.push(word, " ");
    return;
  }
  if (typeof text === "string") {
    out.push(text);
    return;
  }
  if (Array.isArray(content)) for (const child of content as unknown[]) collectText(child, out);
  out.push(" ");
}

/**
 * A plain-text preview of a note body: the text nodes in reading order, whitespace collapsed and
 * trimmed, cut to `MAX_NOTE_EXCERPT` code points. It rides the note row so a sidebar can render
 * without loading the body, which stays off the feed.
 */
export function noteExcerpt(content: unknown): string {
  const parts: string[] = [];
  collectText(content, parts);
  const collapsed = parts.join("").replace(/\s+/g, " ").trim();
  return Array.from(collapsed).slice(0, MAX_NOTE_EXCERPT).join("");
}
