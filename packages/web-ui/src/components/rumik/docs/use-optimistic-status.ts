import { type OptimisticField, useOptimisticValue } from "./use-optimistic-value";

/** A pick replaces the status, so only the newest waiting one is written. */
const STATUS: OptimisticField<string, string> = {
  apply: (_status, picked) => picked,
  same: (a, b) => a === b,
  queue: (_waiting, picked) => [picked],
};

/**
 * A doc's status as the member last picked it, shown before the server answers.
 *
 * See `useOptimisticValue` for the contract of `rev` and `write`.
 */
export function useOptimisticStatus(
  docId: string,
  status: string,
  rev: number,
  write: (status: string) => Promise<number>,
): { status: string; change(status: string): void } {
  const { held, change } = useOptimisticValue(docId, status, rev, write, STATUS);
  return {
    status: held ?? status,
    change: (picked) => change((shown) => (picked === shown ? null : picked)),
  };
}
