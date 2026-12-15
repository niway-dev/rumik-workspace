import { describe, expect, it } from "vitest";

import {
  initialsFromName,
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  listTimeZones,
  prefixFromName,
  sanitizeKey,
  timeZoneLabel,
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

describe("listTimeZones", () => {
  it("lists the runtime's time zones and always includes the device zone", () => {
    const zones = listTimeZones("America/Lima");
    expect(zones).toContain("America/Lima");
    expect(zones.length).toBeGreaterThan(50);
  });
});

describe("timeZoneLabel", () => {
  const winter = new Date("2026-01-15T12:00:00Z");

  it("appends the zone's GMT offset on that date", () => {
    expect(timeZoneLabel("America/Lima", winter)).toBe("America/Lima (GMT-5)");
    expect(timeZoneLabel("Asia/Kolkata", winter)).toBe("Asia/Kolkata (GMT+5:30)");
  });

  it("shows a zone the runtime rejects without an offset", () => {
    expect(timeZoneLabel("Not/AZone", winter)).toBe("Not/AZone");
  });
});
