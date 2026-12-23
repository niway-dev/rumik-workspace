import { useRef, useState } from "react";
import { normalizeDocTags } from "@rumik/domain/docs";

type Edit = { added: string[]; removed: string[] };

/** The edits of one doc that the server has not shown back yet. */
type Session = {
  docId: string;
  write: (tags: string[]) => Promise<void>;
  /** The latest server value seen for this doc. */
  server: string[];
  /** The list of the last write that resolved. */
  confirmed: string[] | null;
  /** Server values known to be older than `confirmed`: the start, and our earlier writes. */
  older: Set<string>;
  /** Edits not written yet; the first one is in flight. */
  pending: Edit[];
  writing: boolean;
};

const key = (tags: readonly string[]) => JSON.stringify(tags);

const apply = (tags: string[], { added, removed }: Edit): string[] => [
  ...tags.filter((tag) => !removed.includes(tag)),
  ...added.filter((tag) => !tags.includes(tag)),
];

/**
 * Every write resolved but the synced row has not caught up. A value this client never wrote is
 * someone else's change, and it shows.
 */
const isAwaitingRow = (session: Session): boolean =>
  session.confirmed !== null &&
  key(session.server) !== key(session.confirmed) &&
  session.older.has(key(session.server));

const shownBy = (session: Session): string[] => {
  if (session.pending.length > 0) {
    return session.pending.reduce(apply, session.confirmed ?? session.server);
  }
  return isAwaitingRow(session) ? session.confirmed! : session.server;
};

/** Writes the queued edits one at a time, each over the list the previous write left. */
async function drain(session: Session, changed: () => void) {
  session.writing = true;
  while (session.pending.length > 0) {
    const base = session.confirmed ?? session.server;
    const next = apply(base, session.pending[0]!);
    if (key(next) !== key(base)) {
      try {
        await session.write(next);
        session.older.add(key(base));
        session.confirmed = next;
      } catch {
        // `write` reported it. The edit is dropped, so the next one does not carry it.
      }
    }
    session.pending.shift();
    changed();
  }
  session.writing = false;
}

/**
 * A doc's manual tags as the member last set them, shown before the server answers.
 *
 * `write` receives the whole list and must reject when the write fails; the list then goes back to
 * the last one that was saved. Writes are sent one at a time, so a quick second edit never
 * overwrites the first with a stale list.
 */
export function useOptimisticTags(
  docId: string,
  tags: readonly string[],
  write: (tags: string[]) => Promise<void>,
): { tags: string[]; change(tags: string[]): void } {
  const ref = useRef<Session | null>(null);
  const [, setVersion] = useState(0);
  const changed = () => setVersion((version) => version + 1);

  let session = ref.current?.docId === docId ? ref.current : null;
  if (session !== null) {
    session.server = normalizeDocTags(tags);
    session.write = write;
    if (!session.writing && session.pending.length === 0 && !isAwaitingRow(session)) {
      ref.current = null;
      session = null;
    }
  }
  const shown = session === null ? [...tags] : shownBy(session);

  const change = (next: string[]) => {
    const current = ref.current?.docId === docId ? ref.current : null;
    const before = current === null ? normalizeDocTags(tags) : shownBy(current);
    const wanted = normalizeDocTags(next);
    const edit = {
      added: wanted.filter((tag) => !before.includes(tag)),
      removed: before.filter((tag) => !wanted.includes(tag)),
    };
    if (edit.added.length === 0 && edit.removed.length === 0) return;
    const target = current ?? {
      docId,
      write,
      server: before,
      confirmed: null,
      older: new Set([key(before)]),
      pending: [],
      writing: false,
    };
    ref.current = target;
    target.pending.push(edit);
    if (!target.writing) void drain(target, changed);
    changed();
  };

  return { tags: shown, change };
}
