/**
 * One JSON value as text: object keys sorted at every depth, arrays in their given order, no
 * whitespace, `undefined` members dropped. Two runs on the same state print the same bytes.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

// See docs/features/cli.md (server data).
export function jsonLine(value: unknown): string {
  const text = stableStringify(value).replace(
    // oxlint-disable-next-line no-control-regex
    /[\u007f-\u009f]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${text}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item) => (item === undefined ? null : sortKeys(item)));
  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const member = source[key];
      if (member !== undefined) out[key] = sortKeys(member);
    }
    return out;
  }
  return value;
}
