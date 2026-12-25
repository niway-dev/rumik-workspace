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
