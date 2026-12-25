import { describe, expect, it } from "vitest";
import { groupTimelineSessions, TIMELINE_SESSION_GAP_MS, type TimelineRevision } from "../timeline";

const MINUTE = 60 * 1000;
const T0 = Date.UTC(2026, 11, 24, 12, 0);

const revision = (
  id: string,
  minutesAgo: number,
  authorId = "ana",
  kind = "member",
): TimelineRevision => ({
  id,
  createdAt: T0 - minutesAgo * MINUTE,
  author: { kind, id: authorId },
});

const ids = (sessions: ReturnType<typeof groupTimelineSessions>) =>
  sessions.map((session) => session.revisions.map((entry) => entry.id));

describe("groupTimelineSessions", () => {
  it("joins revisions of one author less than 30 minutes apart, newest first", () => {
    const sessions = groupTimelineSessions([
      revision("c", 0),
      revision("b", 29),
      revision("a", 58),
    ]);
    // The gap is between neighbours: a long stretch of steady work is one session.
    expect(ids(sessions)).toEqual([["c", "b", "a"]]);
  });

  it("starts a new session at exactly 30 minutes", () => {
    expect(TIMELINE_SESSION_GAP_MS).toBe(30 * MINUTE);
    expect(ids(groupTimelineSessions([revision("b", 0), revision("a", 30)]))).toEqual([
      ["b"],
      ["a"],
    ]);
    const justUnder = [revision("b", 0), revision("a", 30)];
    justUnder[1]!.createdAt += 1;
    expect(ids(groupTimelineSessions(justUnder))).toEqual([["b", "a"]]);
  });

  it("starts a new session when the author changes, and does not rejoin across it", () => {
    const sessions = groupTimelineSessions([
      revision("d", 0),
      revision("c", 1, "bo"),
      revision("b", 2, "bo"),
      revision("a", 3),
    ]);
    expect(ids(sessions)).toEqual([["d"], ["c", "b"], ["a"]]);
  });

  it("keeps an agent apart from a member with the same id", () => {
    expect(
      ids(groupTimelineSessions([revision("b", 0, "x", "agent"), revision("a", 1, "x")])),
    ).toEqual([["b"], ["a"]]);
  });

  it("is whole again once the next page arrives", () => {
    const first = [revision("d", 0), revision("c", 5)];
    const second = [revision("b", 10), revision("a", 90)];
    expect(ids(groupTimelineSessions(first))).toEqual([["d", "c"]]);
    expect(ids(groupTimelineSessions([...first, ...second]))).toEqual([["d", "c", "b"], ["a"]]);
  });

  it("returns nothing for no revisions", () => {
    expect(groupTimelineSessions([])).toEqual([]);
  });
});
