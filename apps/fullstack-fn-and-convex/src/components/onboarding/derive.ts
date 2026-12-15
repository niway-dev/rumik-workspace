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

export type TimeZoneOption = {
  /** IANA identifier, the value the server stores. */
  value: string;
  /** Last path segment, readable: `Buenos_Aires` becomes `Buenos Aires`. */
  city: string;
  /** Everything before the city, such as `America/Argentina`; empty for `UTC`. */
  region: string;
  /** Today's offset as Intl prints it: `GMT-5`, `GMT+5:30`, and `GMT+0` for UTC. Empty when unknown. */
  offsetLabel: string;
  /** The same offset in minutes east of UTC, used for sorting. */
  offsetMinutes: number;
  /** Generic name such as `Peru Time`; empty when the runtime has none. */
  longName: string;
};

const OFFSET_LABEL = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/;

function zoneNamePart(zone: string, at: Date, timeZoneName: "shortOffset" | "longGeneric") {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
}

function offsetMinutesOf(offsetLabel: string): number {
  const match = OFFSET_LABEL.exec(offsetLabel);
  if (!match?.[1]) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === "-" ? -minutes : minutes;
}

function describeZone(zone: string, at: Date): TimeZoneOption {
  const segments = zone.split("/");
  const city = (segments.pop() ?? zone).replaceAll("_", " ");
  let offsetLabel = "";
  let longName = "";
  try {
    offsetLabel = zoneNamePart(zone, at, "shortOffset") ?? "";
    longName = zoneNamePart(zone, at, "longGeneric") ?? "";
  } catch {
    // A zone the runtime cannot format keeps empty labels rather than failing the whole list.
  }
  if (offsetLabel === "GMT") offsetLabel = "GMT+0";
  return {
    value: zone,
    city,
    region: segments.join("/"),
    offsetLabel,
    offsetMinutes: offsetMinutesOf(offsetLabel),
    longName,
  };
}

/**
 * Every zone for the picker, with today's offset, sorted by offset and then city, so the zones
 * that share a clock time sit together. The device zone is always in the list.
 */
export function listTimeZoneOptions(deviceZone: string, at: Date = new Date()): TimeZoneOption[] {
  return listTimeZones(deviceZone)
    .map((zone) => describeZone(zone, at))
    .sort((a, b) => a.offsetMinutes - b.offsetMinutes || a.city.localeCompare(b.city, "en"));
}

/**
 * Case-insensitive substring match on the city, the zone id, the generic name and the offset, so
 * `lima`, `peru`, `gmt-5` and `america/li` all find America/Lima. A blank query matches everything.
 */
export function matchesTimeZone(option: TimeZoneOption, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [option.city, option.value, option.longName, option.offsetLabel].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

/** The headline of a zone, also the closed field's text: `Lima · GMT-5`. */
export function timeZoneDisplay(option: TimeZoneOption): string {
  return option.offsetLabel ? `${option.city} · ${option.offsetLabel}` : option.city;
}
