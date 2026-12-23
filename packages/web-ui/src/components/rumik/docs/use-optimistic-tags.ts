import { useRef, useState } from "react";
import { normalizeDocTags } from "@rumik/domain/docs";

type Edit = { added: string[]; removed: string[] };

/** A tag list and the doc revision that holds it. */
type Saved = { tags: string[]; rev: number };

/** The edits of one doc that the screen's row does not show yet. */
type Session = {
  docId: string;
  write: (tags: string[]) => Promise<number>;
  /** The latest row seen for this doc. */
  server: Saved;
  /** The last write that resolved. */
  confirmed: Saved | null;
  /** Edits not written yet; the first one is in flight. */
  pending: Edit[];
  writing: boolean;
};

const apply = (tags: string[], { added, removed }: Edit): string[] => [
  ...tags.filter((tag) => !removed.includes(tag)),
  ...added.filter((tag) => !tags.includes(tag)),
];

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

/** The newest saved list: the last write's until the row reaches its revision, then the row's. */
const newest = ({ server, confirmed }: Session): string[] =>
  confirmed !== null && server.rev < confirmed.rev ? confirmed.tags : server.tags;

const shownBy = (session: Session): string[] => session.pending.reduce(apply, newest(session));

/** Writes the queued edits one at a time, each over the newest saved list. */
async function drain(session: Session, changed: () => void) {
  session.writing = true;
  while (session.pending.length > 0) {
    const base = newest(session);
    const next = apply(base, session.pending[0]!);
    if (!same(next, base)) {
      try {
        session.confirmed = { tags: next, rev: await session.write(next) };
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
 * `rev` is the revision of the row `tags` come from. `write` receives the whole list, resolves with
 * the revision that saved it and must reject when the write fails; the list then goes back to the
 * last one that was saved. Writes are sent one at a time, so a quick second edit never overwrites
 * the first with a stale list.
 */
export function useOptimisticTags(
  docId: string,
  tags: readonly string[],
  rev: number,
  write: (tags: string[]) => Promise<number>,
): { tags: string[]; change(tags: string[]): void } {
  const ref = useRef<Session | null>(null);
  const [, setVersion] = useState(0);
  const changed = () => setVersion((version) => version + 1);
  const row = (): Saved => ({ tags: normalizeDocTags(tags), rev });

  let session = ref.current?.docId === docId ? ref.current : null;
  if (session !== null) {
    session.server = row();
    session.write = write;
    if (session.confirmed !== null && rev >= session.confirmed.rev) session.confirmed = null;
    if (!session.writing && session.pending.length === 0 && session.confirmed === null) {
      ref.current = null;
      session = null;
    }
  }
  const shown = session === null ? [...tags] : shownBy(session);

  const change = (next: string[]) => {
    const current = ref.current?.docId === docId ? ref.current : null;
    const before = current === null ? row().tags : shownBy(current);
    const wanted = normalizeDocTags(next);
    const edit = {
      added: wanted.filter((tag) => !before.includes(tag)),
      removed: before.filter((tag) => !wanted.includes(tag)),
    };
    if (edit.added.length === 0 && edit.removed.length === 0) return;
    const target = current ?? {
      docId,
      write,
      server: row(),
      confirmed: null,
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
