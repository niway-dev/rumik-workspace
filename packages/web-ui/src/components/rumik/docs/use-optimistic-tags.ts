import { normalizeDocTags } from "@rumik/domain/docs";
import { type OptimisticField, useOptimisticValue } from "./use-optimistic-value";

type Edit = { added: string[]; removed: string[] };

/** Each write sends the whole list, so every edit keeps its place in the queue. */
const TAGS: OptimisticField<string[], Edit> = {
  apply: (tags, { added, removed }) => [
    ...tags.filter((tag) => !removed.includes(tag)),
    ...added.filter((tag) => !tags.includes(tag)),
  ],
  same: (a, b) => a.length === b.length && a.every((tag, index) => tag === b[index]),
  queue: (waiting, edit) => [...waiting, edit],
};

/**
 * A doc's manual tags as the member last set them, shown before the server answers.
 *
 * `write` receives the whole list; see `useOptimisticValue` for the rest of the contract. A quick
 * second edit never overwrites the first with a stale list.
 */
export function useOptimisticTags(
  docId: string,
  tags: readonly string[],
  rev: number,
  write: (tags: string[]) => Promise<number>,
): { tags: string[]; change(tags: string[]): void } {
  const { held, change } = useOptimisticValue(docId, normalizeDocTags(tags), rev, write, TAGS);
  return {
    tags: held ?? [...tags],
    change: (next) =>
      change((before) => {
        const wanted = normalizeDocTags(next);
        const added = wanted.filter((tag) => !before.includes(tag));
        const removed = before.filter((tag) => !wanted.includes(tag));
        return added.length === 0 && removed.length === 0 ? null : { added, removed };
      }),
  };
}
