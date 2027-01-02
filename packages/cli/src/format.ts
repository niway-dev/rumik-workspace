/** `2026-12-17T14:30:00Z`: a timestamp the server sent (milliseconds), in a form people and agents read the same. */
export function fmtTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Aligned columns, two spaces apart, no trailing spaces. */
export function table(rows: string[][]): string {
  if (rows.length === 0) return "";
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows
    .map((row) =>
      row
        .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export function truncate(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

export function indent(text: string, prefix = "  "): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? line : `${prefix}${line}`))
    .join("\n");
}

// See docs/features/cli.md (server data).
export function stripControls(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

/** Text that ends with exactly one newline. */
export function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

export const PRIORITY_NAMES = ["none", "urgent", "high", "medium", "low"] as const;
export type PriorityName = (typeof PRIORITY_NAMES)[number];

export function priorityName(priority: number): string {
  return PRIORITY_NAMES[priority] ?? String(priority);
}

/** `high`, `High` or `2` to 2; anything else is `undefined`. */
export function parsePriority(input: string): number | undefined {
  const trimmed = input.trim().toLowerCase();
  const byName = PRIORITY_NAMES.indexOf(trimmed as PriorityName);
  if (byName >= 0) return byName;
  if (/^[0-4]$/.test(trimmed)) return Number(trimmed);
  return undefined;
}
