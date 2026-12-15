import { describe, expect, it } from "vitest";

import {
  initialsFromName,
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  listTimeZoneOptions,
  matchesTimeZone,
  prefixFromName,
  sanitizeKey,
  timeZoneDisplay,
} from "../derive";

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

describe("listTimeZoneOptions", () => {
  const winter = new Date("2026-01-15T12:00:00Z");

  it("labels Lima with its readable city, region, GMT offset and generic name", () => {
    const lima = listTimeZoneOptions("America/Lima", winter).find(
      (option) => option.value === "America/Lima",
    );
    expect(lima).toEqual({
      value: "America/Lima",
      city: "Lima",
      region: "America",
      offsetLabel: "GMT-5",
      offsetMinutes: -300,
      longName: "Peru Standard Time",
    });
  });

  it("turns underscores in the city into spaces and keeps the nested region", () => {
    const options = listTimeZoneOptions("UTC", winter);
    expect(options.find((option) => option.value === "America/Buenos_Aires")).toMatchObject({
      city: "Buenos Aires",
      region: "America",
    });
    expect(options.find((option) => option.value === "America/Indiana/Knox")).toMatchObject({
      city: "Knox",
      region: "America/Indiana",
    });
  });

  it("parses half-hour offsets into minutes", () => {
    // The runtime lists Kolkata as Asia/Calcutta, so Kolkata is here as the device zone.
    const kolkata = listTimeZoneOptions("Asia/Kolkata", winter).find(
      (option) => option.value === "Asia/Kolkata",
    );
    expect(kolkata).toMatchObject({ offsetLabel: "GMT+5:30", offsetMinutes: 330 });
  });

  it("prints UTC as GMT+0 so every offset has a sign", () => {
    const utc = listTimeZoneOptions("UTC", winter).find((option) => option.value === "UTC");
    expect(utc).toMatchObject({ offsetLabel: "GMT+0", offsetMinutes: 0 });
  });

  it("sorts by offset, then by city", () => {
    const options = listTimeZoneOptions("UTC", winter);
    const minutes = options.map((option) => option.offsetMinutes);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    for (let i = 1; i < options.length; i++) {
      const [previous, current] = [options[i - 1], options[i]];
      if (previous.offsetMinutes === current.offsetMinutes) {
        expect(previous.city.localeCompare(current.city, "en")).toBeLessThanOrEqual(0);
      }
    }
  });

  it("includes the device zone even when the runtime does not list it", () => {
    const options = listTimeZoneOptions("Etc/GMT+5", winter);
    expect(options.find((option) => option.value === "Etc/GMT+5")).toMatchObject({
      offsetLabel: "GMT-5",
      offsetMinutes: -300,
    });
  });

  it("keeps a device zone the runtime cannot format, with no offset", () => {
    const options = listTimeZoneOptions("Not/AZone", winter);
    expect(options.find((option) => option.value === "Not/AZone")).toMatchObject({
      city: "AZone",
      offsetLabel: "",
    });
  });
});

describe("matchesTimeZone", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const lima = listTimeZoneOptions("UTC", winter).find(
    (option) => option.value === "America/Lima",
  )!;

  it("matches the city, the zone id, the generic name and the offset, ignoring case", () => {
    for (const query of ["lima", "LIMA", "peru", "gmt-5", "america/li", "peru standard"]) {
      expect(matchesTimeZone(lima, query)).toBe(true);
    }
  });

  it("treats a blank query as matching everything and rejects unrelated text", () => {
    expect(matchesTimeZone(lima, "   ")).toBe(true);
    expect(matchesTimeZone(lima, "tokyo")).toBe(false);
  });
});

describe("timeZoneDisplay", () => {
  const winter = new Date("2026-01-15T12:00:00Z");

  it("shows the city and offset, the closed field's text", () => {
    const lima = listTimeZoneOptions("UTC", winter).find(
      (option) => option.value === "America/Lima",
    )!;
    expect(timeZoneDisplay(lima)).toBe("Lima · GMT-5");
  });

  it("shows the city alone when the offset is unknown", () => {
    const unknown = listTimeZoneOptions("Not/AZone", winter).find(
      (option) => option.value === "Not/AZone",
    )!;
    expect(timeZoneDisplay(unknown)).toBe("AZone");
  });
});
