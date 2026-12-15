/*
 * Pure helpers for the onboarding wizard. The validity checks mirror
 * packages/convex-api/convex/model/validation.ts, so the wizard disables Next exactly when the
 * server would reject the value.
 */

const DIACRITICS = /[̀-ͯ]/g;
const UPPERCASE_KEY = /^[A-Z]{2,5}$/;
const SLUG = /^[a-z0-9-]{3,32}$/;
/** `DOC-N` keys belong to the docs bank, so no issue prefix may be exactly `DOC`. */
const RESERVED_PREFIX = "DOC";

/** The name's words reduced to ASCII capitals, accents folded away. */
function asciiWords(name: string): string[] {
  return name
    .normalize("NFD")
    .replace(DIACRITICS, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);
}

/**
 * Initials of the words when there are two or more, else the first letters of the one word; at
 * most five. A single letter is doubled, so the result always passes the two-capital rule.
 */
function deriveKey(name: string): string {
  const words = asciiWords(name);
  if (words.length === 0) return "";
  const letters =
    words.length >= 2
      ? words
          .map((word) => word[0])
          .join("")
          .slice(0, 5)
      : words[0].slice(0, 5);
  return letters.length === 1 ? letters.repeat(2) : letters;
}

/** Default issue prefix for a workspace name. Never `DOC`, which the server reserves. */
export function prefixFromName(name: string): string {
  const key = deriveKey(name);
  return key === RESERVED_PREFIX ? "DOCS" : key;
}

/** Default team key for a team name. Team keys do not have the document reservation. */
export function keyFromName(name: string): string {
  return deriveKey(name);
}

/** Uppercases, then drops every character outside A to Z and keeps at most five. */
export function sanitizeKey(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 5);
}

export function isUppercaseKey(value: string): boolean {
  return UPPERCASE_KEY.test(value);
}

export function isIssuePrefix(value: string): boolean {
  return UPPERCASE_KEY.test(value) && value !== RESERVED_PREFIX;
}

export function isSlug(value: string): boolean {
  return SLUG.test(value);
}

/** Capitals of the first two words, for the preview avatar. */
export function initialsFromName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

/** Every time zone the runtime knows, with the device zone included even if the list lacks it. */
export function listTimeZones(deviceZone: string): string[] {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const zones = supported.length > 0 ? [...supported] : ["UTC"];
  return !deviceZone || zones.includes(deviceZone) ? zones : [deviceZone, ...zones];
}

/**
 * `America/Lima (GMT-5)`: the zone with its current UTC offset, so a long list is easy to scan.
 * The offset is today's (daylight saving shifts it), and a zone the runtime rejects shows bare.
 */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  try {
    const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    return offset ? `${zone} (${offset})` : zone;
  } catch {
    return zone;
  }
}
