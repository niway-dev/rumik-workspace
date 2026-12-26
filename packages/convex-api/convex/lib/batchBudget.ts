// What one mutation of a resumable cleanup may read before it hands over to the next one
// (`draftRetention.ts`, `trashRetention.ts`).

import { getDocumentSize, type Value } from "convex/values";

/** One pass stops at whichever it reaches first. A write reads its row again, which also counts. */
export const BATCH_BYTES = 4 * 1024 * 1024;
export const BATCH_ROWS = 200;

export const sizeOf = (row: object): number => getDocumentSize(row as Record<string, Value>);

export function newBudget() {
  let bytes = 0;
  let rows = 0;
  return {
    read(row: object) {
      rows += 1;
      bytes += sizeOf(row);
    },
    reread(row: object) {
      bytes += sizeOf(row);
    },
    spent: () => bytes >= BATCH_BYTES || rows >= BATCH_ROWS,
  };
}
export type Budget = ReturnType<typeof newBudget>;
