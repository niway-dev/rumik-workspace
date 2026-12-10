/**
 * Accepts only a same-origin path: it starts with `/`, its second character is neither `/` nor
 * `\` (a browser would read either as another host), and it holds no control character and no `\`.
 */
export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/")) return undefined;
  if (value[1] === "/" || value[1] === "\\") return undefined;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || char === "\\") return undefined;
  }
  return value;
}
