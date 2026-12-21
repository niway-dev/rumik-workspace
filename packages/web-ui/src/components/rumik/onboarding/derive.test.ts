import { describe, expect, it } from "vitest";

import {
  initialsFromName,
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  listTimeZoneGroups,
  matchesTimeZoneGroup,
  prefixFromName,
  sanitizeKey,
  timeZoneGroupDisplay,
} from "./derive";

describe("prefixFromName", () => {
  it("uses the initials of the words", () => {
    expect(prefixFromName("cristian tech")).toBe("CT");
  });

  it("uses the first letters of a single word, up to five", () => {
    expect(prefixFromName("Rumik")).toBe("RUMIK");
    expect(prefixFromName("Rumikworkspace")).toBe("RUMIK");
  });

  it("never returns DOC, the prefix reserved for documents", () => {
    expect(prefixFromName("doc")).toBe("DOCS");
    expect(prefixFromName("Documentation Operations Center")).toBe("DOCS");
  });

  it("returns two to five capitals, or an empty string when the name has no letters", () => {
    for (const name of ["a", "Ana María", "1234", "  ", "Ñandú Core Team Extra Words", "x y z"]) {
      const prefix = prefixFromName(name);
      if (prefix !== "") expect(prefix).toMatch(/^[A-Z]{2,5}$/);
    }
    expect(prefixFromName("1234")).toBe("");
    expect(prefixFromName("  ")).toBe("");
  });

  it("pads a single letter so the result still passes the two-capital rule", () => {
    expect(prefixFromName("a")).toBe("AA");
  });
});

describe("keyFromName", () => {
  it("derives the team key from the team name", () => {
    expect(keyFromName("Core")).toBe("CORE");
  });

  it("does not apply the document-prefix reservation to team keys", () => {
    expect(keyFromName("doc")).toBe("DOC");
  });
});

describe("sanitizeKey", () => {
  it("uppercases and drops anything outside A to Z", () => {
    expect(sanitizeKey("cs-")).toBe("CS");
    expect(sanitizeKey("c1s 2")).toBe("CS");
  });

  it("keeps at most five letters", () => {
    expect(sanitizeKey("abcdefgh")).toBe("ABCDE");
  });
});

describe("validity checks mirror the server", () => {
  it("accepts two to five capitals as a key", () => {
    expect(isUppercaseKey("CS")).toBe(true);
    expect(isUppercaseKey("ABCDE")).toBe(true);
    expect(isUppercaseKey("C")).toBe(false);
    expect(isUppercaseKey("ABCDEF")).toBe(false);
    expect(isUppercaseKey("CS-")).toBe(false);
  });

  it("rejects DOC as an issue prefix only", () => {
    expect(isIssuePrefix("DOC")).toBe(false);
    expect(isIssuePrefix("DOCS")).toBe(true);
    expect(isIssuePrefix("CS")).toBe(true);
  });

  it("accepts slugs of 3 to 32 lowercase characters, digits and dashes", () => {
    expect(isSlug("rumik-core")).toBe(true);
    expect(isSlug("ab")).toBe(false);
    expect(isSlug("Rumik")).toBe(false);
    expect(isSlug("a".repeat(33))).toBe(false);
  });
});

describe("initialsFromName", () => {
  it("takes the first letter of the first two words", () => {
    expect(initialsFromName("Cristian Sotomayor")).toBe("CS");
    expect(initialsFromName("Ada")).toBe("A");
    expect(initialsFromName("")).toBe("");
  });
});

describe("listTimeZoneGroups", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const groups = listTimeZoneGroups("UTC", winter);

  it("collapses zones that share an offset and a generic name into one row", () => {
    const eastern = groups.filter((group) => group.zones.includes("America/New_York"));
    expect(eastern).toHaveLength(1);
    expect(eastern[0]!).toMatchObject({
      value: "America/New_York",
      offsetLabel: "GMT-5",
      offsetMinutes: -300,
      longName: "Eastern Time",
    });
    expect(eastern[0]!.zones).toEqual(
      expect.arrayContaining(["America/New_York", "America/Detroit"]),
    );
    expect(eastern[0]!.cities).toEqual(expect.arrayContaining(["New York", "Detroit"]));
    expect(eastern[0]!.countries).toEqual(expect.arrayContaining(["Canada", "United States"]));
  });

  it("keeps Central Time as its own row, apart from Eastern Time", () => {
    const central = groups.find((group) => group.zones.includes("America/Chicago"));
    expect(central).toMatchObject({ longName: "Central Time", offsetMinutes: -360 });
    expect(central?.zones).not.toContain("America/New_York");
  });

  it("describes Lima with its offset, generic name and country", () => {
    const lima = groups.find((group) => group.zones.includes("America/Lima"));
    expect(lima).toEqual({
      value: "America/Lima",
      offsetLabel: "GMT-5",
      offsetMinutes: -300,
      // The runtime's ICU data names Peru's generic time as its standard time.
      longName: "Peru Standard Time",
      cities: ["Lima"],
      countries: ["Peru"],
      zones: ["America/Lima"],
    });
  });

  it("sorts rows by offset, then by generic name", () => {
    const keys = groups.map((group) => [group.offsetMinutes, group.longName] as const);
    const sorted = [...keys].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1], "en"));
    expect(keys).toEqual(sorted);
  });

  it("lists every runtime zone exactly once, and has fewer rows than zones", () => {
    const all = Intl.supportedValuesOf("timeZone");
    const zones = groups.flatMap((group) => group.zones);
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toEqual(expect.arrayContaining(all));
    expect(groups.length).toBeLessThan(all.length);
  });

  it("makes the device zone the value of its own row", () => {
    const detroitRows = listTimeZoneGroups("America/Detroit", winter);
    const row = detroitRows.find((group) => group.zones.includes("America/Detroit"));
    expect(row?.value).toBe("America/Detroit");
    expect(row?.zones).toContain("America/New_York");
  });

  it("adds a device zone the runtime does not list", () => {
    const rows = listTimeZoneGroups("Not/AZone", winter);
    expect(rows.find((group) => group.value === "Not/AZone")?.zones).toEqual(["Not/AZone"]);
  });
});

describe("matchesTimeZoneGroup", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const groups = listTimeZoneGroups("UTC", winter);
  const lima = groups.find((group) => group.zones.includes("America/Lima"))!;
  const eastern = groups.find((group) => group.zones.includes("America/New_York"))!;

  it.each(["lima", "LIMA", "peru", "america/li", "gmt-5", "gmt -5", "utc-5", "-5"])(
    "matches Lima for %s",
    (query) => {
      expect(matchesTimeZoneGroup(lima, query)).toBe(true);
    },
  );

  it.each(["eastern", "new york", "united states", "detroit", "america/detroit"])(
    "matches Eastern Time for %s",
    (query) => {
      expect(matchesTimeZoneGroup(eastern, query)).toBe(true);
    },
  );

  it("does not match Lima for an unrelated query", () => {
    expect(matchesTimeZoneGroup(lima, "tokyo")).toBe(false);
    expect(matchesTimeZoneGroup(lima, "gmt+9")).toBe(false);
  });

  it("matches every row for a blank query", () => {
    expect(matchesTimeZoneGroup(lima, "   ")).toBe(true);
  });
});

describe("timeZoneGroupDisplay", () => {
  const winter = new Date("2026-01-15T12:00:00Z");

  it("reads as the generic name and the offset", () => {
    const lima = listTimeZoneGroups("UTC", winter).find((group) =>
      group.zones.includes("America/Lima"),
    )!;
    expect(timeZoneGroupDisplay(lima)).toBe("Peru Standard Time · GMT-5");
  });

  it("shows the city alone when the runtime has no offset for the zone", () => {
    const unknown = listTimeZoneGroups("Not/AZone", winter).find(
      (group) => group.value === "Not/AZone",
    )!;
    expect(timeZoneGroupDisplay(unknown)).toBe("AZone");
  });
});
