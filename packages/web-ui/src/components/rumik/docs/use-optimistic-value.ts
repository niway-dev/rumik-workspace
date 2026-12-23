import { useRef, useState } from "react";

/** A value and the doc revision that holds it. */
type Saved<Value> = { value: Value; rev: number };

/** How a member's edits of one field apply. An edit is never `null`. */
export type OptimisticField<Value, Edit> = {
  apply(value: Value, edit: Edit): Value;
  same(a: Value, b: Value): boolean;
  /** The edits still waiting behind the write in flight, once `edit` is made. */
  queue(waiting: Edit[], edit: Edit): Edit[];
};

/** The edits of one doc that the screen's row does not show yet. */
type Session<Value, Edit> = {
  docId: string;
  field: OptimisticField<Value, Edit>;
  write: (value: Value) => Promise<number>;
  /** The latest row seen for this doc. */
  server: Saved<Value>;
  /** The last write that resolved. */
  confirmed: Saved<Value> | null;
  /** Edits not written yet; while `writing`, the first one is in flight. */
  pending: Edit[];
  writing: boolean;
};

/** The newest saved value: the last write's until the row reaches its revision, then the row's. */
const newest = <Value, Edit>({ server, confirmed }: Session<Value, Edit>): Value =>
  confirmed !== null && server.rev < confirmed.rev ? confirmed.value : server.value;

const shownBy = <Value, Edit>(session: Session<Value, Edit>): Value =>
  session.pending.reduce(session.field.apply, newest(session));

/** Writes the queued edits one at a time, each over the newest saved value. */
async function drain<Value, Edit>(session: Session<Value, Edit>, changed: () => void) {
  session.writing = true;
  while (session.pending.length > 0) {
    const base = newest(session);
    const next = session.field.apply(base, session.pending[0]!);
    if (!session.field.same(next, base)) {
      try {
        session.confirmed = { value: next, rev: await session.write(next) };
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
 * One field of a doc as the member last set it, shown before the server answers.
 *
 * `rev` is the revision of the row `value` comes from. `write` resolves with the revision that saved
 * the value and must reject when the write fails; the value then goes back to the last one that was
 * saved. Writes are sent one at a time.
 *
 * `held` is `null` when the row is all there is to show. `change` receives the shown value and
 * returns the edit, or `null` for no edit.
 */
export function useOptimisticValue<Value, Edit>(
  docId: string,
  value: Value,
  rev: number,
  write: (value: Value) => Promise<number>,
  field: OptimisticField<Value, Edit>,
): { held: Value | null; change(edit: (shown: Value) => Edit | null): void } {
  const ref = useRef<Session<Value, Edit> | null>(null);
  const [, setVersion] = useState(0);
  const changed = () => setVersion((version) => version + 1);

  let session = ref.current?.docId === docId ? ref.current : null;
  if (session !== null) {
    session.server = { value, rev };
    session.write = write;
    if (session.confirmed !== null && rev >= session.confirmed.rev) session.confirmed = null;
    if (!session.writing && session.pending.length === 0 && session.confirmed === null) {
      ref.current = null;
      session = null;
    }
  }

  const change = (edit: (shown: Value) => Edit | null) => {
    const current = ref.current?.docId === docId ? ref.current : null;
    const made = edit(current === null ? value : shownBy(current));
    if (made === null) return;
    const target = current ?? {
      docId,
      field,
      write,
      server: { value, rev },
      confirmed: null,
      pending: [],
      writing: false,
    };
    ref.current = target;
    const inFlight = target.pending.slice(0, target.writing ? 1 : 0);
    target.pending = [...inFlight, ...field.queue(target.pending.slice(inFlight.length), made)];
    if (!target.writing) void drain(target, changed);
    changed();
  };

  return { held: session === null ? null : shownBy(session), change };
}
