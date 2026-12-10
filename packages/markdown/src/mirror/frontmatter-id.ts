const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ID_LINE = new RegExp(`^id:[ \\t]*(?:"(${UUID})"|'(${UUID})'|(${UUID}))[ \\t]*$`);
const ANY_ID_LINE = /^id:/;

/**
 * The document id in a file's frontmatter, or `null`. A splitter, not a YAML parser: the block
 * is the lines between a first line that is exactly `---` and the next such line, and only a
 * top-level `id:` line holding a UUIDv7 counts. An unterminated block, a malformed id or two
 * `id:` lines give `null`.
 */
export function readFrontmatterId(content: string): string | null {
  const text = content.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end === -1) return null;
  const idLines = lines.slice(1, end).filter((line) => ANY_ID_LINE.test(line));
  if (idLines.length !== 1) return null;
  const match = ID_LINE.exec(idLines[0]!);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}
