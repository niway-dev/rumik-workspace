// What may leave the browser or the Worker: docs/features/telemetry.md.
const MAX_TEXT = 300;
/** Read at most this much: the rest is cut anyway, and a long text would make the patterns slow. */
const MAX_READ = 2_000;
/** An apostrophe inside a word ("can't"), or text between single quotes or backticks, closed or not. */
const SINGLE_QUOTED = /\w'|(['`])[\s\S]+?(?:\1(?!\w)|$)/g;
/** The browser's own words before the name of a property, a function or a class of the page. */
const NAMES_CODE = /(?:\((?:reading|setting) |Failed to execute (?:'\w+' on )?)$/;
const OWN_BUNDLE = /^https?:\/\/[^/\s]+\/assets\/[\w./-]+\.js$/;

/** Removes what a person wrote, and who and where they are, from the text of an error. */
export function scrubText(text: string): string {
  if (/is not valid JSON/i.test(text)) return "The text is not valid JSON";
  return text
    .slice(0, MAX_READ)
    .replace(/\s*\[Request ID: \w+\]/g, "")
    .replace(/"(?:\\.|[^"\\])*(?:"|$)/g, '"…"')
    .replace(/“[^”]*(?:”|$)/g, "“…”")
    .replace(SINGLE_QUOTED, (match, quote: string | undefined, at: number, whole: string) => {
      const isCode = /^'[\w$]+'$/.test(match) && NAMES_CODE.test(whole.slice(0, at));
      return quote === undefined || isCode ? match : `${quote}…${quote}`;
    })
    .replace(/(?:https?|wss?|file|blob):\/*[^\s)]+/g, (url) =>
      OWN_BUNDLE.test(url) ? url : "<url>",
    )
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, "<email>")
    .replace(/(^|[\s(])\/(?!assets\/)[\w$-]+\/[^\s)]*/g, "$1<path>")
    .slice(0, MAX_TEXT);
}

/** `scrubText` on every string of a value. */
export function scrubDeep(value: unknown): unknown {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map(scrubDeep);
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubDeep(item)]));
  }
  return value;
}
