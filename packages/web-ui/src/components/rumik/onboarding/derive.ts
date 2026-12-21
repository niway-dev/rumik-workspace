/*
 * Pure helpers for the onboarding wizard. The validity checks mirror
 * packages/convex-api/convex/model/validation.ts, so the wizard disables Next exactly when the
 * server would reject the value.
 */

import { ZONE_COUNTRY } from "./zone-countries";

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
      : words[0]!.slice(0, 5);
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

/** Lowercase, runs of non `[a-z0-9]` become `-`, cut to 32 characters, edge dashes trimmed. */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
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

export type TimeZoneGroup = {
  /** IANA zone the row stores: the device zone when it is in the row, else a preferred zone, else the first alphabetically. */
  value: string;
  /** Today's offset as Intl prints it: `GMT-5`, `GMT+5:30`, and `GMT+0` for UTC. Empty when unknown. */
  offsetLabel: string;
  /** The same offset in minutes east of UTC, used for grouping and sorting. */
  offsetMinutes: number;
  /** Generic name the runtime gives the zones of this row, such as `Eastern Time`. Empty when unknown. */
  longName: string;
  /** Readable city names, the row's value city first, then the rest alphabetically by zone id. */
  cities: string[];
  /** English country names for the zones of this row. Zones without a known country add nothing. */
  countries: string[];
  /** Every IANA zone collapsed into this row, sorted. */
  zones: string[];
};

/** Zones that represent a row when the device zone is not in it, most recognisable first. */
const PREFERRED_ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Lima",
  "America/Bogota",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires",
  "Europe/London",
  "Europe/Paris",
  "Europe/Madrid",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Australia/Sydney",
  "Pacific/Auckland",
  "UTC",
];

const OFFSET_LABEL = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/;
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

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

type ZoneInfo = {
  zone: string;
  city: string;
  offsetLabel: string;
  offsetMinutes: number;
  longName: string;
};

function describeZone(zone: string, at: Date): ZoneInfo {
  const city = (zone.split("/").pop() ?? zone).replaceAll("_", " ");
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
    zone,
    city,
    offsetLabel,
    offsetMinutes: offsetMinutesOf(offsetLabel),
    longName,
  };
}

function toGroup(members: ZoneInfo[], deviceZone: string): TimeZoneGroup {
  const zones = members.map((member) => member.zone).sort();
  const value =
    (zones.includes(deviceZone) && deviceZone) ||
    PREFERRED_ZONES.find((zone) => zones.includes(zone)) ||
    members[0]!.zone;
  const representative = members.find((member) => member.zone === value) ?? members[0]!;
  const cities = [
    representative.city,
    ...members
      .filter((member) => member.zone !== value)
      .sort((a, b) => a.zone.localeCompare(b.zone, "en"))
      .map((member) => member.city),
  ];
  const countries = [
    ...new Set(
      zones.flatMap((zone) => {
        const code = ZONE_COUNTRY[zone];
        return code ? [regionNames.of(code) ?? code] : [];
      }),
    ),
  ].sort((a, b) => a.localeCompare(b, "en"));
  return {
    value,
    offsetLabel: representative.offsetLabel,
    offsetMinutes: representative.offsetMinutes,
    longName: representative.longName,
    cities: [...new Set(cities)],
    countries,
    zones,
  };
}

/**
 * The picker rows: every zone the runtime knows, collapsed so that zones sharing an offset and a
 * generic name (New York and Detroit both read `Eastern Time` at GMT-5) become one row. Sorted by
 * offset, then by generic name. The device zone is always listed, and it is the value of its row.
 */
export function listTimeZoneGroups(deviceZone: string, at: Date = new Date()): TimeZoneGroup[] {
  const rows = new Map<string, ZoneInfo[]>();
  for (const zone of listTimeZones(deviceZone)) {
    const info = describeZone(zone, at);
    const key = `${info.offsetMinutes}|${info.longName}`;
    rows.set(key, [...(rows.get(key) ?? []), info]);
  }
  return [...rows.values()]
    .map((members) => toGroup(members, deviceZone))
    .sort(
      (a, b) => a.offsetMinutes - b.offsetMinutes || a.longName.localeCompare(b.longName, "en"),
    );
}

/** `+5` or `-5` with no GMT or UTC prefix becomes `gmt+5` or `gmt-5`; `utc-5` becomes `gmt-5`. */
function offsetNeedleOf(needle: string): string | null {
  const compact = needle.replace(/\s+/g, "").replace(/^utc/, "gmt");
  if (compact.startsWith("gmt")) return compact;
  if (!/^[+-]?\d/.test(compact)) return null;
  return /^[+-]/.test(compact) ? `gmt${compact}` : `gmt+${compact}`;
}

/**
 * Case-insensitive match on the generic name, the offset, any city, any country and any zone id.
 * `lima`, `peru`, `eastern`, `new york`, `united states`, `gmt -5`, `utc-5` and `-5` all work.
 * A blank query matches every row.
 */
export function matchesTimeZoneGroup(group: TimeZoneGroup, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const offset = offsetNeedleOf(needle);
  if (offset !== null && group.offsetLabel.toLowerCase().includes(offset)) return true;
  return [group.longName, ...group.cities, ...group.countries, ...group.zones].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

/** The headline of a row, also the closed field's text: `Eastern Time · GMT-5`. */
export function timeZoneGroupDisplay(group: TimeZoneGroup): string {
  const name = group.longName || group.cities[0] || group.value;
  return group.offsetLabel ? `${name} · ${group.offsetLabel}` : name;
}
