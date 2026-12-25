/**
 * Keeps the previous object of an item that did not change, so `memo` on a row or a card holds.
 * `buildBoard` returns new objects for every issue; this compares its output with the last one by
 * value. It is a comparison of results, not a cache by inputs: a parent title, a sub-issue count,
 * a label or a member name comes from another row, so an issue's own row cannot say whether its
 * item changed.
 */

import { useEffect, useMemo, useRef } from "react";

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Equality of plain data: primitives by `Object.is`, arrays by length and index, plain objects by
 * their own keys. Anything else (a `Date`, a `Map`, a function, a class instance) is equal only to
 * itself. It allocates no key arrays: it runs for every item of a board on every edit.
 */
function isSameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!isSameData(a[index], b[index])) return false;
    }
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  // Keys of `a` not yet matched by a key of `b`; `undefined` values count as keys.
  let unmatched = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    if (!Object.hasOwn(b, key) || !isSameData(a[key], b[key])) return false;
    unmatched += 1;
  }
  for (const key in b) if (Object.hasOwn(b, key)) unmatched -= 1;
  return unmatched === 0;
}

type Identified = { id: string };

/**
 * `groups` with every item that equals the previous item of its id replaced by that previous
 * object. Nothing is mutated: each group is copied with its other fields. `byId` holds the returned
 * items only, for the next call.
 */
export function reuseUnchangedItems<G extends { items: Identified[] }>(
  previousById: ReadonlyMap<string, G["items"][number]>,
  groups: readonly G[],
): { groups: G[]; byId: Map<string, G["items"][number]> } {
  const byId = new Map<string, G["items"][number]>();
  const next = groups.map((group) => ({
    ...group,
    items: group.items.map((item: G["items"][number]) => {
      const previous = previousById.get(item.id);
      const kept = previous !== undefined && isSameData(previous, item) ? previous : item;
      byId.set(kept.id, kept);
      return kept;
    }),
  }));
  return { groups: next, byId };
}

/**
 * The same for a lookup map: a value equal to the previous one under its key is the previous
 * object, and a map with nothing changed is the previous map.
 */
export function reuseUnchangedValues<K, V>(
  previous: ReadonlyMap<K, V>,
  next: ReadonlyMap<K, V>,
): ReadonlyMap<K, V> {
  const out = new Map<K, V>();
  let same = previous.size === next.size;
  for (const [key, value] of next) {
    const before = previous.get(key);
    const reused = before !== undefined && isSameData(before, value);
    out.set(key, reused ? before : value);
    if (!reused) same = false;
  }
  return same ? previous : out;
}

/**
 * `reuseUnchangedItems` against the last committed render. Pass groups that are already memoized:
 * the comparison runs once per new `groups`.
 */
export function useStableItems<G extends { items: Identified[] }>(groups: readonly G[]): G[] {
  const committed = useRef<ReadonlyMap<string, G["items"][number]>>(new Map());
  const stable = useMemo(() => reuseUnchangedItems(committed.current, groups), [groups]);
  // Written after the commit, never during render: a discarded render must not become "previous".
  useEffect(() => {
    committed.current = stable.byId;
  }, [stable]);
  return stable.groups;
}

/** `reuseUnchangedValues` against the last committed render. Pass an already memoized map. */
export function useStableMap<K, V>(map: ReadonlyMap<K, V>): ReadonlyMap<K, V> {
  const committed = useRef<ReadonlyMap<K, V>>(map);
  const stable = useMemo(() => reuseUnchangedValues(committed.current, map), [map]);
  useEffect(() => {
    committed.current = stable;
  }, [stable]);
  return stable;
}
