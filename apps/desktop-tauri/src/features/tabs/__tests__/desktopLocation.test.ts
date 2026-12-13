import { describe, expect, it } from "vitest";
import {
  dedupKey,
  parseLocation,
  rootKey,
  sameLocation,
  type DesktopLocation,
} from "../desktop-location";

const team = (teamId: string, peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});

describe("dedupKey", () => {
  it("keys a team view by its team", () => {
    expect(dedupKey(team("t1"))).toBe("team:t1");
  });

  it("keys an open peek by its issue, whatever the team", () => {
    expect(dedupKey(team("t1", "i9"))).toBe("issue:i9");
  });

  it("keys settings alone", () => {
    expect(dedupKey({ kind: "settings" })).toBe("settings");
  });

  it("ignores the layout", () => {
    expect(dedupKey({ ...team("t1"), layout: "board" } as DesktopLocation)).toBe("team:t1");
  });
});

describe("my-day locations", () => {
  const today: DesktopLocation = { kind: "my-day", view: "today" };
  const week: DesktopLocation = { kind: "my-day", view: "this-week" };

  it("deduplicates and roots per view", () => {
    expect(dedupKey(today)).toBe("my-day:today");
    expect(dedupKey(week)).toBe("my-day:this-week");
    expect(rootKey(today)).toBe("my-day:today");
    expect(rootKey(today)).not.toBe(rootKey(team("t1")));
  });

  it("compares by kind and view", () => {
    expect(sameLocation(today, { kind: "my-day", view: "today" })).toBe(true);
    expect(sameLocation(today, week)).toBe(false);
    expect(sameLocation(today, { kind: "settings" })).toBe(false);
    expect(sameLocation(today, team("t1"))).toBe(false);
  });

  it("parses a stored location and drops an unknown view", () => {
    expect(parseLocation({ kind: "my-day", view: "today", extra: 1 })).toEqual(today);
    expect(parseLocation({ kind: "my-day", view: "month" })).toBeNull();
    expect(parseLocation({ kind: "my-day" })).toBeNull();
  });
});

describe("rootKey", () => {
  it("is the team for any peek or layout of it", () => {
    expect(rootKey(team("t1", "i9"))).toBe(
      rootKey({ ...team("t1"), layout: "board" } as DesktopLocation),
    );
    expect(rootKey(team("t1"))).not.toBe(rootKey(team("t2")));
  });

  it("tells settings from a team", () => {
    expect(rootKey({ kind: "settings" })).not.toBe(rootKey(team("t1")));
  });
});

describe("sameLocation", () => {
  it("compares every field", () => {
    expect(sameLocation(team("t1"), team("t1"))).toBe(true);
    expect(sameLocation(team("t1"), team("t1", "i1"))).toBe(false);
    expect(sameLocation(team("t1"), { ...team("t1"), layout: "board" } as DesktopLocation)).toBe(
      false,
    );
    expect(sameLocation({ kind: "settings" }, { kind: "settings" })).toBe(true);
    expect(sameLocation({ kind: "settings" }, team("t1"))).toBe(false);
  });
});

describe("parseLocation", () => {
  it("accepts both kinds and drops unknown fields", () => {
    expect(parseLocation({ kind: "settings", extra: 1 })).toEqual({ kind: "settings" });
    expect(
      parseLocation({ kind: "team-issues", teamId: "t", layout: "board", peekIssueId: null, x: 1 }),
    ).toEqual({
      kind: "team-issues",
      teamId: "t",
      layout: "board",
      peekIssueId: null,
    });
  });

  it.each([
    null,
    "settings",
    {},
    { kind: "doc" },
    { kind: "team-issues", teamId: "", layout: "list", peekIssueId: null },
    { kind: "team-issues", teamId: "t", layout: "grid", peekIssueId: null },
    { kind: "team-issues", teamId: "t", layout: "list", peekIssueId: 3 },
    { kind: "team-issues", teamId: "t", layout: "list" },
  ])("rejects %j", (value) => {
    expect(parseLocation(value)).toBeNull();
  });
});
