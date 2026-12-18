/**
 * The doc the editor shows: the live answer when there is one, else the warm replica's.
 *
 * `null` is an answer ("not found, or you cannot read it") and must not fall back: a doc that
 * becomes unreadable would otherwise stay on "Loading…" instead of showing the access-lost
 * message. Only `undefined` (no answer yet) asks the replica.
 */
export function resolveLiveDoc<T>(
  live: T | null | undefined,
  fromReplica: () => T | undefined,
): T | null | undefined {
  return live !== undefined ? live : fromReplica();
}
