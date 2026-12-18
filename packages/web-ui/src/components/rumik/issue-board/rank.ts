import { generateKeyBetween } from "fractional-indexing";

/**
 * The `sortKey` for a card dropped into `index` of a column: strictly between the keys of the
 * visible neighbours, so one `updateIssue` patch places it.
 *
 * `keys` are the sort keys of the target column's cards in display order, with the dragged card
 * already removed. An empty key belongs to a draft create, which has no rank yet: it is skipped, so
 * the neighbour is the nearest card that has one. `index` is the slot, `0` (top) to `keys.length`
 * (bottom).
 *
 * Two writers can leave equal keys. When the neighbours are equal (or out of order) the new key
 * goes after the whole run, below the next strictly greater key, so it never throws and the id
 * tie-break of the views keeps the run stable.
 */
export function sortKeyForSlot(keys: readonly string[], index: number): string {
  const slot = Math.max(0, Math.min(index, keys.length));
  let above: string | null = null;
  for (let i = slot - 1; i >= 0; i--) {
    if (keys[i] !== "") {
      above = keys[i]!;
      break;
    }
  }
  let below: string | null = null;
  for (let i = slot; i < keys.length; i++) {
    if (keys[i] !== "") {
      below = keys[i]!;
      break;
    }
  }
  if (above !== null && below !== null && above >= below) {
    const after = above;
    below = keys.slice(slot).find((key) => key !== "" && key > after) ?? null;
  }
  return generateKeyBetween(above, below);
}
