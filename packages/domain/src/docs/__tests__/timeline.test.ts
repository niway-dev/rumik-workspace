import { describe, expect, it } from "vitest";
import { closedDraftExpiresAt, CLOSED_DRAFT_RETENTION_MS } from "../retention";
import {
  draftEntry,
  groupTimelineEntries,
  groupTimelineSessions,
  isTimelineEntryExpired,
  mergeTimeline,
  publishedEntry,
  TIMELINE_SESSION_GAP_MS,
  type DocTimelineDraftVersion,
  type DocTimelineRevision,
  type TimelineRevision,
} from "../timeline";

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

const published = (id: string, minutesAgo: number): DocTimelineRevision => ({
  id,
  createdAt: T0 - minutesAgo * MINUTE,
  author: { kind: "member", id: "ana" },
  source: "publish",
});

const draft = (id: string, minutesAgo: number, expiresAt?: number): DocTimelineDraftVersion => ({
  id,
  kind: expiresAt === undefined ? "checkpoint" : "discarded",
  savedAt: T0 - minutesAgo * MINUTE,
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

const all = <T>(...items: T[]) => ({ items, hasMore: false });
const some = <T>(...items: T[]) => ({ items, hasMore: true });

const merged = (result: ReturnType<typeof mergeTimeline>) => result.entries.map((e) => e.id);

describe("mergeTimeline", () => {
  it("orders both lists by the time of their text", () => {
    const result = mergeTimeline(
      all(published("p1", 1), published("p2", 30)),
      all(draft("d1", 0), draft("d2", 10), draft("d3", 60)),
      T0,
    );
    expect(merged(result)).toEqual(["d1", "p1", "d2", "p2", "d3"]);
    expect(result.waitingOn).toEqual({ published: false, drafts: false });
  });

  it("holds back what may belong below the next page of the other list", () => {
    const drafts = some(draft("d1", 0), draft("d2", 20));
    const revisions = all(published("p1", 10), published("p2", 30), published("p3", 50));
    const first = mergeTimeline(revisions, drafts, T0);
    expect(merged(first)).toEqual(["d1", "p1", "d2"]);
    expect(first.waitingOn).toEqual({ published: false, drafts: true });

    const next = mergeTimeline(revisions, all(...drafts.items, draft("d3", 40)), T0);
    expect(merged(next)).toEqual(["d1", "p1", "d2", "p2", "d3", "p3"]);
  });

  it("asks only for the list that limits when both have older pages", () => {
    const result = mergeTimeline(
      some(published("p1", 5), published("p2", 90)),
      some(draft("d1", 0), draft("d2", 40)),
      T0,
    );
    expect(merged(result)).toEqual(["d1", "p1", "d2"]);
    expect(result.waitingOn).toEqual({ published: false, drafts: true });
  });

  it("shows nothing below a list whose older page is all it has left", () => {
    const result = mergeTimeline(all(published("p1", 5)), some<DocTimelineDraftVersion>(), T0);
    expect(merged(result)).toEqual([]);
    expect(result.waitingOn).toEqual({ published: false, drafts: true });
  });

  it("leaves a draft version out from the moment it expires, and still pages by it", () => {
    const drafts = some(draft("d1", 0, T0 + MINUTE), draft("d2", 20, T0));
    const result = mergeTimeline(all(published("p1", 10), published("p2", 30)), drafts, T0);
    expect(merged(result)).toEqual(["d1", "p1"]);
    expect(merged(mergeTimeline(all(), drafts, T0 + MINUTE))).toEqual([]);
  });

  it("expires a closed draft seven days after it closed, and never an open one", () => {
    const closedAt = T0;
    const expiresAt = closedDraftExpiresAt(closedAt);
    expect(expiresAt).toBe(closedAt + CLOSED_DRAFT_RETENTION_MS);
    const entry = draftEntry(draft("d1", 0, expiresAt));
    expect(isTimelineEntryExpired(entry, expiresAt - 1)).toBe(false);
    expect(isTimelineEntryExpired(entry, expiresAt)).toBe(true);
    expect(isTimelineEntryExpired(draftEntry(draft("d2", 0)), Infinity)).toBe(false);
    expect(isTimelineEntryExpired(publishedEntry(published("p1", 0)), Infinity)).toBe(false);
  });
});

describe("groupTimelineEntries", () => {
  it("never joins a draft version to a published session, which it splits", () => {
    const entries = mergeTimeline(
      all(published("p1", 0), published("p2", 10), published("p3", 20)),
      all(draft("d1", 15), draft("d2", 16)),
      T0,
    ).entries;
    expect(
      groupTimelineEntries(entries).map((group) =>
        group.type === "draft" ? group.id : group.revisions.map((r) => r.id),
      ),
    ).toEqual([["p1", "p2"], "d1", "d2", ["p3"]]);
  });
});
