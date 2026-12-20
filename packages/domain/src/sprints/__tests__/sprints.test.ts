import { describe, expect, it } from "vitest";
import {
  defaultSprintDates,
  endsOnWhenClosedEarly,
  isFinishedCategory,
  isOpenSprint,
  isSprintDue,
  nextSprint,
  resolveTeamZone,
  sprintLabel,
  sprintState,
  sprintsOverlap,
  startNextSprintOn,
  teamToday,
  validateSprintDates,
  type SprintLike,
} from "../sprints";

const sprint = (id: string, startsOn: string, endsOn: string, extra: Partial<SprintLike> = {}) => ({
  id,
  startsOn,
  endsOn,
  ...extra,
});

describe("sprintState", () => {
  const s = sprint("a", "2026-12-07", "2026-12-20");
  it("follows the dates", () => {
    expect(sprintState(s, "2026-12-06")).toBe("upcoming");
    expect(sprintState(s, "2026-12-07")).toBe("active");
    expect(sprintState(s, "2026-12-20")).toBe("active");
    expect(sprintState(s, "2026-12-21")).toBe("ended");
  });
  it("closing and closed beat the dates", () => {
    expect(sprintState({ ...s, closingAt: 1 }, "2026-12-10")).toBe("closing");
    expect(sprintState({ ...s, closingAt: 1, closedAt: 2 }, "2026-12-10")).toBe("closed");
  });
});

describe("isSprintDue", () => {
  it("is due only after the last day", () => {
    const s = sprint("a", "2026-12-07", "2026-12-20");
    expect(isSprintDue(s, "2026-12-20")).toBe(false);
    expect(isSprintDue(s, "2026-12-21")).toBe(true);
    expect(isSprintDue({ ...s, closedAt: 1 }, "2027-01-01")).toBe(false);
  });
  it("uses the team's zone, so the same instant is due in one zone and not in another", () => {
    const s = sprint("a", "2026-12-07", "2026-12-20");
    // 2026-12-21T02:00Z is still the 20th in Los Angeles and already the 21st in Madrid.
    const now = Date.parse("2026-12-21T02:00:00Z");
    expect(isSprintDue(s, teamToday(now, "America/Los_Angeles"))).toBe(false);
    expect(isSprintDue(s, teamToday(now, "Europe/Madrid"))).toBe(true);
  });
  it("follows a DST change: the civil date is read at run time, not stored as a UTC instant", () => {
    const s = sprint("a", "2026-03-01", "2026-03-28");
    // Madrid switches to summer time on 2026-03-29 at 01:00Z; the 29th starts at 23:00Z the 28th.
    expect(teamToday(Date.parse("2026-03-28T22:59:00Z"), "Europe/Madrid")).toBe("2026-03-28");
    expect(teamToday(Date.parse("2026-03-28T23:00:00Z"), "Europe/Madrid")).toBe("2026-03-29");
    expect(isSprintDue(s, teamToday(Date.parse("2026-03-28T23:00:00Z"), "Europe/Madrid"))).toBe(
      true,
    );
    // After the switch Madrid is UTC+2, so the 30th starts at 22:00Z the 29th; a fixed UTC+1
    // offset would still read the 29th at 22:00Z.
    expect(teamToday(Date.parse("2026-03-29T21:59:00Z"), "Europe/Madrid")).toBe("2026-03-29");
    expect(teamToday(Date.parse("2026-03-29T22:00:00Z"), "Europe/Madrid")).toBe("2026-03-30");
  });
});

describe("resolveTeamZone", () => {
  it("prefers the team, then the workspace, then UTC, and skips an unknown name", () => {
    expect(resolveTeamZone("Asia/Tokyo", "Europe/Madrid")).toBe("Asia/Tokyo");
    expect(resolveTeamZone(undefined, "Europe/Madrid")).toBe("Europe/Madrid");
    expect(resolveTeamZone(null, null)).toBe("UTC");
    expect(resolveTeamZone("Not/AZone", "Europe/Madrid")).toBe("Europe/Madrid");
  });
});

describe("validateSprintDates", () => {
  const others = [sprint("a", "2026-12-07", "2026-12-20"), sprint("b", "2027-01-04", "2027-01-17")];
  it("accepts a gap between two sprints", () => {
    expect(
      validateSprintDates({ startsOn: "2026-12-21", endsOn: "2027-01-03" }, others),
    ).toBeNull();
  });
  it("refuses a shared day, even the boundary", () => {
    expect(validateSprintDates({ startsOn: "2026-12-20", endsOn: "2026-12-27" }, others)).toEqual({
      overlaps: "a",
    });
  });
  it("ignores an archived sprint but not a closed one", () => {
    expect(
      validateSprintDates({ startsOn: "2026-12-10", endsOn: "2026-12-12" }, [
        { ...others[0]!, archivedAt: 1 },
      ]),
    ).toBeNull();
    expect(
      validateSprintDates({ startsOn: "2026-12-10", endsOn: "2026-12-12" }, [
        { ...others[0]!, closedAt: 1 },
      ]),
    ).toEqual({ overlaps: "a" });
  });
  it("refuses bad dates, an end before the start and more than 366 days", () => {
    expect(validateSprintDates({ startsOn: "2026-02-30", endsOn: "2026-03-01" }, [])).toBe(
      "invalid-date",
    );
    expect(validateSprintDates({ startsOn: "2026-12-10", endsOn: "2026-12-09" }, [])).toBe(
      "end-before-start",
    );
    expect(validateSprintDates({ startsOn: "2026-01-01", endsOn: "2026-12-31" }, [])).toBeNull();
    expect(validateSprintDates({ startsOn: "2026-01-01", endsOn: "2027-01-02" }, [])).toBe(
      "too-long",
    );
  });
  it("sprintsOverlap is inclusive on both ends", () => {
    expect(sprintsOverlap(others[0]!, { startsOn: "2026-12-20", endsOn: "2026-12-21" })).toBe(true);
    expect(sprintsOverlap(others[0]!, { startsOn: "2026-12-21", endsOn: "2026-12-22" })).toBe(
      false,
    );
  });
});

describe("nextSprint", () => {
  const a = sprint("a", "2026-12-07", "2026-12-20");
  const c = sprint("c", "2027-01-18", "2027-01-31");
  const b = sprint("b", "2026-12-21", "2027-01-03");
  it("is the earliest open sprint that starts after this one ends", () => {
    expect(nextSprint([c, b, a], a)?.id).toBe("b");
  });
  it("skips closed, closing and archived sprints", () => {
    expect(nextSprint([a, { ...b, closedAt: 1 }, c], a)?.id).toBe("c");
    expect(nextSprint([a, { ...b, closingAt: 1 }, c], a)?.id).toBe("c");
    expect(nextSprint([a, { ...b, archivedAt: 1 }, c], a)?.id).toBe("c");
  });
  it("is null when there is none, and never an earlier sprint", () => {
    expect(nextSprint([a, b], b)).toBeNull();
    expect(nextSprint([a], a)).toBeNull();
  });
});

describe("helpers", () => {
  it("labels a sprint with and without a name", () => {
    expect(sprintLabel({ number: 12 })).toBe("Sprint 12");
    expect(sprintLabel({ number: 12, name: " Hardening " })).toBe("Sprint 12: Hardening");
    expect(sprintLabel({ number: 3, name: "  " })).toBe("Sprint 3");
  });
  it("tells finished categories and open sprints", () => {
    expect(isFinishedCategory("completed")).toBe(true);
    expect(isFinishedCategory("canceled")).toBe(true);
    expect(isFinishedCategory("started")).toBe(false);
    expect(isFinishedCategory(undefined)).toBe(false);
    expect(isOpenSprint(sprint("a", "2026-12-07", "2026-12-20"))).toBe(true);
    expect(isOpenSprint(sprint("a", "2026-12-07", "2026-12-20", { archivedAt: 1 }))).toBe(false);
  });
});

describe("defaultSprintDates", () => {
  it("starts today, for two weeks, when the team has no sprint", () => {
    expect(defaultSprintDates([], "2026-12-18")).toEqual({
      startsOn: "2026-12-18",
      endsOn: "2026-12-31",
    });
  });

  it("starts the day after the last live sprint ends", () => {
    const rows = [
      sprint("a", "2026-12-07", "2026-12-20"),
      sprint("b", "2026-12-21", "2027-01-03", { archivedAt: 1 }),
    ];
    expect(defaultSprintDates(rows, "2026-12-18")).toEqual({
      startsOn: "2026-12-21",
      endsOn: "2027-01-03",
    });
  });

  it("starts today when every sprint already ended", () => {
    expect(
      defaultSprintDates([sprint("a", "2026-11-01", "2026-11-14")], "2026-12-18").startsOn,
    ).toBe("2026-12-18");
  });
});

describe("endsOnWhenClosedEarly", () => {
  const planned = { startsOn: "2026-03-02", endsOn: "2026-03-15" };

  it("ends the sprint the day before the day it is closed", () => {
    expect(endsOnWhenClosedEarly(planned, "2026-03-09")).toBe("2026-03-08");
  });

  it("trims a close on the last day too, so the next sprint can start that day", () => {
    expect(endsOnWhenClosedEarly(planned, "2026-03-15")).toBe("2026-03-14");
  });

  it("never ends before the first day: a close on the first day keeps one day", () => {
    expect(endsOnWhenClosedEarly(planned, "2026-03-02")).toBe("2026-03-02");
    expect(
      endsOnWhenClosedEarly({ startsOn: "2026-03-02", endsOn: "2026-03-02" }, "2026-03-02"),
    ).toBe("2026-03-02");
  });

  it("leaves a sprint that already ended alone", () => {
    expect(endsOnWhenClosedEarly(planned, "2026-03-16")).toBe("2026-03-15");
    expect(endsOnWhenClosedEarly(planned, "2026-06-01")).toBe("2026-03-15");
  });

  it("crosses a month and a year boundary", () => {
    expect(
      endsOnWhenClosedEarly({ startsOn: "2026-12-20", endsOn: "2027-01-02" }, "2027-01-01"),
    ).toBe("2026-12-31");
    expect(
      endsOnWhenClosedEarly({ startsOn: "2026-02-20", endsOn: "2026-03-10" }, "2026-03-01"),
    ).toBe("2026-02-28");
  });
});

describe("startNextSprintOn", () => {
  const next = { startsOn: "2026-03-23", endsOn: "2026-04-05" };

  it("is today when the closed sprint ended yesterday", () => {
    expect(startNextSprintOn({ endsOn: "2026-03-08" }, next, "2026-03-09")).toBe("2026-03-09");
  });

  it("is tomorrow when the closed sprint started and ended today", () => {
    expect(startNextSprintOn({ endsOn: "2026-03-09" }, next, "2026-03-09")).toBe("2026-03-10");
  });

  it("is today, not a past day, when the closed sprint ended long ago", () => {
    expect(startNextSprintOn({ endsOn: "2026-02-01" }, next, "2026-03-09")).toBe("2026-03-09");
  });

  it("is null when the next sprint already starts that day or earlier", () => {
    expect(startNextSprintOn({ endsOn: "2026-03-08" }, next, "2026-03-23")).toBeNull();
    expect(startNextSprintOn({ endsOn: "2026-03-22" }, next, "2026-03-23")).toBeNull();
  });

  it("is null when the first free day is past the next sprint's last day", () => {
    expect(
      startNextSprintOn(
        { endsOn: "2026-03-09" },
        { startsOn: "2026-03-10", endsOn: "2026-03-09" },
        "2026-03-09",
      ),
    ).toBeNull();
  });
});
