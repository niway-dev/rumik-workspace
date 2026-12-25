import type { Actor } from "../scope/actor";

/** Revisions of one author closer than this are one session of a document's timeline. */
export const TIMELINE_SESSION_GAP_MS = 30 * 60 * 1000;

export type TimelineRevision = {
  id: string;
  createdAt: number;
  author: { kind: string; id: string };
};

export type DocRevisionSource = "save" | "publish" | "ot_snapshot" | "agent" | "mirror";

/** One entry of a document's timeline: a published revision's metadata, without its text. */
export type DocTimelineRevision = {
  id: string;
  createdAt: number;
  author: Actor;
  source: DocRevisionSource;
};

export type TimelineSession<T extends TimelineRevision> = {
  /** Newest first. */
  revisions: [T, ...T[]];
};

/**
 * Groups revisions, given newest first, into sessions: each one is less than 30 minutes newer than
 * the next and written by the same author. Give it every page loaded so far as one list: a session
 * that a page boundary cuts is then whole again as soon as the older page arrives.
 */
export function groupTimelineSessions<T extends TimelineRevision>(
  revisions: readonly T[],
): TimelineSession<T>[] {
  const sessions: TimelineSession<T>[] = [];
  let previous: T | undefined;
  for (const revision of revisions) {
    const session = sessions[sessions.length - 1];
    if (
      session !== undefined &&
      previous !== undefined &&
      previous.author.kind === revision.author.kind &&
      previous.author.id === revision.author.id &&
      previous.createdAt - revision.createdAt < TIMELINE_SESSION_GAP_MS
    ) {
      session.revisions.push(revision);
    } else {
      sessions.push({ revisions: [revision] });
    }
    previous = revision;
  }
  return sessions;
}

/** A safety version of the reader's own draft, as their timeline lists it. */
export type DocTimelineDraftVersion = {
  id: string;
  /** `checkpoint`: an earlier text of a draft. `discarded`: the last text of a closed one. */
  kind: "checkpoint" | "discarded";
  /** When the draft held this text. */
  savedAt: number;
  /** When a closed draft's text stops being recoverable; absent while the draft is open. */
  expiresAt?: number;
};

export type DocTimelineEntry =
  | { type: "published"; id: string; at: number; revision: DocTimelineRevision }
  | { type: "draft"; id: string; at: number; version: DocTimelineDraftVersion };

export const publishedEntry = (revision: DocTimelineRevision): DocTimelineEntry => ({
  type: "published",
  id: revision.id,
  at: revision.createdAt,
  revision,
});

export const draftEntry = (version: DocTimelineDraftVersion): DocTimelineEntry => ({
  type: "draft",
  id: version.id,
  at: version.savedAt,
  version,
});

export function isTimelineEntryExpired(entry: DocTimelineEntry, now: number): boolean {
  if (entry.type === "published") return false;
  return entry.version.expiresAt !== undefined && entry.version.expiresAt <= now;
}

/** What is loaded of one paged list, newest first, and whether it has older pages. */
export type TimelineSource<T> = { items: readonly T[]; hasMore: boolean };

/**
 * One timeline out of the published revisions and the reader's draft versions. A list with older
 * pages can still hold anything older than its oldest loaded item, so nothing older than that is
 * shown yet, from either list: an entry never appears above ones already on screen. `waitingOn`
 * names the lists whose next page moves that limit. Expired draft versions are left out.
 */
export function mergeTimeline(
  published: TimelineSource<DocTimelineRevision>,
  drafts: TimelineSource<DocTimelineDraftVersion>,
  now: number,
): { entries: DocTimelineEntry[]; waitingOn: { published: boolean; drafts: boolean } } {
  const publishedEntries = published.items.map(publishedEntry);
  const draftEntries = drafts.items.map(draftEntry);
  // A list with nothing older never limits; one with older pages and nothing loaded limits all.
  const floor = (entries: DocTimelineEntry[], hasMore: boolean) =>
    hasMore ? (entries[entries.length - 1]?.at ?? Infinity) : -Infinity;
  const publishedFloor = floor(publishedEntries, published.hasMore);
  const draftFloor = floor(draftEntries, drafts.hasMore);
  const limit = Math.max(publishedFloor, draftFloor);
  return {
    entries: [...publishedEntries, ...draftEntries]
      .filter((entry) => entry.at >= limit && !isTimelineEntryExpired(entry, now))
      .sort((a, b) => b.at - a.at),
    waitingOn: {
      published: published.hasMore && publishedFloor === limit,
      drafts: drafts.hasMore && draftFloor === limit,
    },
  };
}

export type TimelineGroup =
  | { type: "session"; revisions: [DocTimelineRevision, ...DocTimelineRevision[]] }
  | { type: "draft"; id: string; version: DocTimelineDraftVersion };

/**
 * Groups a merged timeline: published revisions into sessions, each draft version on its own. A
 * draft version also ends the session above it, so the list stays in time order.
 */
export function groupTimelineEntries(entries: readonly DocTimelineEntry[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  let run: DocTimelineRevision[] = [];
  const closeRun = () => {
    for (const { revisions } of groupTimelineSessions(run)) {
      groups.push({ type: "session", revisions });
    }
    run = [];
  };
  for (const entry of entries) {
    if (entry.type === "published") {
      run.push(entry.revision);
      continue;
    }
    closeRun();
    groups.push({ type: "draft", id: entry.id, version: entry.version });
  }
  closeRun();
  return groups;
}
